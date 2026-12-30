#!/usr/bin/env node
/**
 * Logical portal MySQL backup helper.
 *
 *   node scripts/portal-backup.mjs dump --out portal-<stamp>.sql.gz
 *   node scripts/portal-backup.mjs verify portal-<stamp>.sql.gz
 *
 * `dump` reads DATABASE_URL from the environment (never from argv, never
 * printed), streams `mysqldump` through gzip while hashing, writes the archive
 * with mode 0600 plus a `.sha256` sidecar, then verifies the archive before it
 * reports success. The password is passed to mysqldump through MYSQL_PWD so it
 * does not appear in the process list.
 *
 * `verify` checks the sidecar or supplied digest, gzip integrity, every portal
 * table, the audit hash-chain columns, the chain-state table, and that the
 * drizzle migration table recorded at least one applied migration.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants as fsConstants, createWriteStream, realpathSync } from "node:fs";
import { chmod, mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename, dirname, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";

export const REQUIRED_PORTAL_TABLES = [
  "users",
  "terms_versions",
  "submissions",
  "rubric_versions",
  "validation_results",
  "evaluations",
  "decisions",
  "withdrawals",
  "automated_assessment_runs",
  "portal_audit_events",
  "portal_audit_chain_state",
  "__drizzle_migrations",
];

export const REQUIRED_AUDIT_COLUMNS = ["prevHash", "hash", "hashVersion"];

const MAX_SIDECAR_BYTES = 256;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
const ALLOWED_MYSQLDUMP_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "SYSTEMROOT"];

export function parseMysqlUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("DATABASE_URL is required for a dump.");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("DATABASE_URL is not a valid mysql:// URL.");
  }
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mysql2:") {
    throw new Error("DATABASE_URL must use the mysql:// scheme.");
  }
  let database;
  let user;
  let password;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    throw new Error("DATABASE_URL contains invalid percent-encoding.");
  }
  if (!database || database.includes("/") || database.startsWith("-") || !/^[A-Za-z0-9][A-Za-z0-9_$-]{0,63}$/.test(database)) {
    throw new Error("DATABASE_URL must name exactly one valid database identifier.");
  }
  if (!parsed.hostname || parsed.hostname.startsWith("-") || !/^[A-Za-z0-9._:\[\]-]+$/.test(parsed.hostname)) {
    throw new Error("DATABASE_URL must include a valid host.");
  }
  if (user && (user.startsWith("-") || !/^[A-Za-z0-9._@-]{1,128}$/.test(user))) {
    throw new Error("DATABASE_URL contains an invalid database username.");
  }
  const portText = parsed.port || "3306";
  if (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    throw new Error("DATABASE_URL has an invalid port.");
  }
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ""),
    port: portText,
    user: user || undefined,
    password: password || undefined,
    database,
  };
}

const MAX_LINE_PREFIX_BYTES = 4096;
const NOFOLLOW_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

async function readBoundedSidecar(path) {
  const handle = await open(path, NOFOLLOW_FLAGS);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_SIDECAR_BYTES) {
      throw new Error("too large");
    }
    const buf = Buffer.alloc(MAX_SIDECAR_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > MAX_SIDECAR_BYTES) throw new Error("too large");
    return buf.subarray(0, total);
  } finally {
    await handle.close();
  }
}

function parseSidecar(content, expectedFilename) {
  const match = String(content).trim().match(/^([a-f0-9]{64})(?:\s+\*?(.+))?$/i);
  if (!match) throw new Error("The .sha256 sidecar is malformed.");
  const recordedName = match[2] ? basename(match[2].trim()) : null;
  if (expectedFilename && recordedName && recordedName !== basename(expectedFilename)) {
    throw new Error("The .sha256 sidecar filename does not match the backup archive.");
  }
  return match[1].toLowerCase();
}

export async function verifyPortalBackup(filePath, expectedSha256, { maxUncompressedBytes = DEFAULT_MAX_UNCOMPRESSED_BYTES } = {}) {
  const file = resolve(filePath);
  const problems = [];
  let sha256 = null;
  let compressedBytes = 0;
  let uncompressedBytes = 0;
  const tables = new Map();
  let currentTable = null;
  let migrationsRecorded = false;
  let dumpCompleted = false;
  let checksumSource = null;
  let gzipOk = false;

  let handle;
  try {
    handle = await open(file, NOFOLLOW_FLAGS);
  } catch (error) {
    if (error?.code === "ELOOP") {
      return { ok: false, file, problems: [{ code: "not_a_file", message: "The backup path must not be a symlink." }] };
    }
    return { ok: false, file, problems: [{ code: "missing_file", message: "The backup file does not exist." }] };
  }

  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      return { ok: false, file, problems: [{ code: "not_a_file", message: "The backup path is not a regular file." }] };
    }

    let expected = expectedSha256 ? String(expectedSha256).trim().toLowerCase() : null;
    if (expected) {
      if (!/^[a-f0-9]{64}$/.test(expected)) {
        problems.push({ code: "invalid_checksum", message: "--sha256 must be a 64-character hex digest." });
        expected = null;
      } else {
        checksumSource = "argument";
      }
    }
    try {
      const sidecarRaw = await readBoundedSidecar(`${file}.sha256`);
      const sidecar = parseSidecar(sidecarRaw.toString("utf8"), file);
      if (expected && sidecar !== expected) {
        problems.push({ code: "checksum_mismatch", message: "The supplied digest does not match the .sha256 sidecar." });
      } else if (!expected) {
        expected = sidecar;
        checksumSource = "sidecar";
      }
    } catch (error) {
      if (error?.code === "ENOENT") {
        if (!expected) {
          problems.push({ code: "checksum_missing", message: "No .sha256 sidecar or --sha256 digest was provided." });
        }
      } else {
        problems.push({ code: "checksum_invalid", message: "The .sha256 sidecar could not be read or is malformed." });
      }
    }

    if (!file.endsWith(".sql.gz")) {
      problems.push({ code: "unexpected_extension", message: "A portal backup must be a .sql.gz archive." });
    }

    // Hash the archive from the exact opened descriptor first so tampered or
    // checksum-less archives are never decompressed.
    const hash = createHash("sha256");
    const chunkBuf = Buffer.alloc(64 * 1024);
    let readPos = 0;
    try {
      while (true) {
        const { bytesRead } = await handle.read(chunkBuf, 0, chunkBuf.length, readPos);
        if (bytesRead === 0) break;
        const slice = chunkBuf.subarray(0, bytesRead);
        hash.update(slice);
        compressedBytes += bytesRead;
        readPos += bytesRead;
      }
      sha256 = hash.digest("hex");
      if (expected && sha256 !== expected) {
        problems.push({ code: "checksum_mismatch", message: "The archive SHA-256 does not match the expected digest." });
      }
    } catch {
      problems.push({ code: "read_failed", message: "The backup file could not be read." });
    }

    if (problems.length > 0) {
      return {
        ok: false,
        file,
        compressedBytes,
        uncompressedBytes,
        sha256,
        checksumSource,
        tables: [],
        problems,
      };
    }

    try {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      let discardingLine = false;
      const processLine = (rawLine) => {
        const line = rawLine.trim();
        const createMatch = line.match(/^CREATE TABLE (?:IF NOT EXISTS )?`([A-Za-z0-9_]+)`/i);
        if (createMatch) {
          currentTable = createMatch[1];
          if (!tables.has(currentTable)) tables.set(currentTable, new Set());
          return;
        }
        if (currentTable) {
          if (/^\)\s*(?:ENGINE=|;|$)/i.test(line) || line.startsWith(") ENGINE")) {
            currentTable = null;
            return;
          }
          const columnMatch = line.match(/^`([A-Za-z0-9_]+)`\s+/);
          if (columnMatch) tables.get(currentTable).add(columnMatch[1]);
        }
        if (/^INSERT INTO `__drizzle_migrations`/i.test(line)) migrationsRecorded = true;
        if (/^--\s*Dump completed on\b/i.test(line)) dumpCompleted = true;
      };
      const feedText = (text) => {
        let start = 0;
        while (start < text.length) {
          const nl = text.indexOf("\n", start);
          if (nl === -1) {
            if (!discardingLine) {
              const remainder = text.slice(start);
              if (pending.length + remainder.length > MAX_LINE_PREFIX_BYTES) {
                pending = (pending + remainder).slice(0, MAX_LINE_PREFIX_BYTES);
                discardingLine = true;
              } else {
                pending += remainder;
              }
            }
            break;
          }
          if (!discardingLine) {
            const segment = text.slice(start, nl);
            const combined = pending.length + segment.length > MAX_LINE_PREFIX_BYTES
              ? (pending + segment).slice(0, MAX_LINE_PREFIX_BYTES)
              : pending + segment;
            processLine(combined);
          } else {
            processLine(pending);
          }
          pending = "";
          discardingLine = false;
          start = nl + 1;
        }
      };
      const scan = new Transform({
        transform(chunk, _encoding, callback) {
          uncompressedBytes += chunk.length;
          if (uncompressedBytes > maxUncompressedBytes) {
            const error = new Error("backup_too_large");
            error.code = "BACKUP_TOO_LARGE";
            callback(error);
            return;
          }
          feedText(decoder.write(chunk));
          callback();
        },
        flush(callback) {
          feedText(decoder.end());
          if (pending) processLine(pending);
          callback();
        },
      });
      const sourceStream = handle.createReadStream({ start: 0, autoClose: false });
      await pipeline(sourceStream, createGunzip(), scan);
      gzipOk = true;
    } catch (error) {
      if (error?.code === "BACKUP_TOO_LARGE") {
        problems.push({ code: "backup_too_large", message: "The decompressed backup exceeded the safety byte limit." });
      } else {
        problems.push({ code: "gzip_invalid", message: "The archive is not valid gzip data." });
      }
    }

    const missingTables = REQUIRED_PORTAL_TABLES.filter(table => !tables.has(table));
    if (missingTables.length > 0) {
      problems.push({ code: "missing_tables", message: `Missing required tables: ${missingTables.join(", ")}.` });
    }
    const auditColumns = tables.get("portal_audit_events") ?? new Set();
    const missingAuditColumns = REQUIRED_AUDIT_COLUMNS.filter(column => !auditColumns.has(column));
    if (!missingTables.includes("portal_audit_events") && missingAuditColumns.length > 0) {
      problems.push({
        code: "missing_audit_columns",
        message: `portal_audit_events is missing hash-chain columns: ${missingAuditColumns.join(", ")}.`,
      });
    }
    const chainColumns = tables.get("portal_audit_chain_state");
    if (chainColumns && !chainColumns.has("tipHash")) {
      problems.push({ code: "missing_chain_state_column", message: "portal_audit_chain_state is missing tipHash." });
    }
    if (!missingTables.includes("__drizzle_migrations") && !migrationsRecorded) {
      problems.push({ code: "missing_migrations", message: "No applied migration row was found in __drizzle_migrations." });
    }
    if (gzipOk && !dumpCompleted) {
      problems.push({ code: "dump_incomplete", message: "The dump is missing the '-- Dump completed on' completion trailer." });
    }
  } finally {
    await handle.close();
  }

  return {
    ok: problems.length === 0,
    file,
    compressedBytes,
    uncompressedBytes,
    sha256,
    checksumSource,
    gzipOk,
    dumpCompleted,
    tables: [...tables.keys()].sort(),
    migrationsRecorded,
    problems,
  };
}

function buildMinimalEnv(password) {
  const env = {};
  for (const key of ALLOWED_MYSQLDUMP_ENV_KEYS) {
    if (typeof process.env[key] === "string") env[key] = process.env[key];
  }
  if (password) env.MYSQL_PWD = password;
  return env;
}

export async function dumpPortalBackup({
  outPath,
  databaseUrl = process.env.DATABASE_URL,
  mysqldump = process.env.OVANITE_MYSQLDUMP || "mysqldump",
  mysqlSslCa = process.env.OVANITE_MYSQL_SSL_CA,
  now = new Date(),
  force = false,
} = {}) {
  if (!outPath) throw new Error("--out <file.sql.gz> is required.");
  const target = resolve(outPath);
  if (!target.endsWith(".sql.gz")) throw new Error("The dump path must end with .sql.gz.");
  if (force === false) {
    try {
      await stat(target);
      throw new Error("The dump path already exists. Choose a new name or pass --force.");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  const connection = parseMysqlUrl(databaseUrl);
  const targetDir = dirname(target);
  const firstCreatedDir = await mkdir(targetDir, { recursive: true, mode: 0o700 });
  if (firstCreatedDir) {
    // Tighten only directories created by this call, never existing parents like /tmp or cwd.
    let current = targetDir;
    const stopAt = dirname(resolve(firstCreatedDir));
    while (current !== stopAt && current !== dirname(current)) {
      await chmod(current, 0o700).catch(() => {});
      current = dirname(current);
    }
  }
  const tempPath = `${target}.${randomBytes(6).toString("hex")}.partial`;

  const args = [
    "--host", connection.host,
    "--port", connection.port,
    "--ssl-mode=VERIFY_IDENTITY",
    "--single-transaction",
    "--quick",
    "--routines",
    "--triggers",
    "--set-gtid-purged=OFF",
    "--default-character-set=utf8mb4",
    "--no-tablespaces",
  ];
  if (mysqlSslCa) {
    const trimmedCa = String(mysqlSslCa).trim();
    if (!trimmedCa || trimmedCa.startsWith("-") || /[\x00-\x1f\x7f]/.test(trimmedCa)) {
      throw new Error("OVANITE_MYSQL_SSL_CA must be a valid file path.");
    }
    args.push(`--ssl-ca=${trimmedCa}`);
  }
  if (connection.user) args.push("--user", connection.user);
  args.push("--", connection.database);

  const env = buildMinimalEnv(connection.password);

  const startedAt = Date.now();
  const hash = createHash("sha256");
  const hasher = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  let child;
  try {
    child = spawn(mysqldump, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    throw new Error("mysqldump could not be started. Install the MySQL client tools.");
  }

  let stderrBytes = 0;
  child.stderr.on("data", chunk => {
    stderrBytes += chunk.length;
    // Bound captured error output; contents are never printed or stored.
    if (stderrBytes > 64 * 1024) child.kill("SIGKILL");
  });

  const exitPromise = new Promise((resolveExit, rejectExit) => {
    child.on("error", () => rejectExit(new Error("mysqldump could not be started. Install the MySQL client tools.")));
    child.on("close", (code, signal) => resolveExit({ code, signal }));
  });

  try {
    const writePromise = pipeline(
      child.stdout,
      createGzip({ level: 9 }),
      hasher,
      createWriteStream(tempPath, { mode: 0o600, flags: "wx" }),
    );
    const [{ code, signal }] = await Promise.all([exitPromise, writePromise]);
    if (code !== 0) {
      const reason = signal ? `signal ${signal}` : `code ${code}`;
      throw new Error(`mysqldump exited with ${reason}. The partial backup was removed.`);
    }
    await chmod(tempPath, 0o600);
    await rename(tempPath, target);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    if (error instanceof Error && (error.message.startsWith("mysqldump") || error.message.includes("partial backup"))) {
      throw error;
    }
    throw new Error("The dump pipeline failed. The partial backup was removed.");
  }

  const sha256 = hash.digest("hex");
  const sidecarPath = `${target}.sha256`;
  const tempSidecar = `${sidecarPath}.${randomBytes(6).toString("hex")}.partial`;
  try {
    await writeFile(tempSidecar, `${sha256}  ${basename(target)}\n`, { mode: 0o600, flag: "wx" });
    await chmod(tempSidecar, 0o600);
    await rename(tempSidecar, sidecarPath);
  } catch {
    await rm(tempSidecar, { force: true }).catch(() => {});
    await rm(target, { force: true }).catch(() => {});
    throw new Error("The checksum sidecar could not be written. The dump was removed.");
  }

  const verification = await verifyPortalBackup(target, sha256);
  if (!verification.ok) {
    await rm(target, { force: true }).catch(() => {});
    await rm(`${target}.sha256`, { force: true }).catch(() => {});
    const codes = verification.problems.map(problem => problem.code).join(", ");
    throw new Error(`The backup failed verification (${codes}). The dump was removed.`);
  }

  return {
    ok: true,
    file: target,
    compressedBytes: verification.compressedBytes,
    uncompressedBytes: verification.uncompressedBytes,
    sha256,
    tables: verification.tables.length,
    durationMs: Date.now() - startedAt,
    createdAt: now.toISOString(),
  };
}

function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = { command, force: false };
  const positional = [];
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    const readValue = () => {
      const next = rest[index + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`Missing value for ${argument}`);
      }
      index += 1;
      return next;
    };
    if (argument === "--out") options.outPath = readValue();
    else if (argument === "--sha256") options.sha256 = readValue();
    else if (argument === "--force") options.force = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument.startsWith("-")) throw new Error(`Unknown argument: ${argument}`);
    else positional.push(argument);
  }
  options.positional = positional;
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help || !options.command) {
    console.log("Usage:\n  node scripts/portal-backup.mjs dump --out <file.sql.gz>\n  node scripts/portal-backup.mjs verify <file.sql.gz> [--sha256 <hex>]");
    return 0;
  }
  if (options.command === "dump") {
    const result = await dumpPortalBackup({ outPath: options.outPath, force: options.force });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (options.command === "verify") {
    const file = options.positional[0];
    if (!file) throw new Error("Pass the .sql.gz backup path to verify.");
    const result = await verifyPortalBackup(file, options.sha256);
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  throw new Error(`Unknown command: ${options.command}`);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main()
    .then(code => { process.exitCode = code; })
    .catch(error => {
      console.error(error instanceof Error ? error.message : "Portal backup failed.");
      process.exitCode = 1;
    });
}
