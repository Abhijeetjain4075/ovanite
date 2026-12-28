import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { afterEach, describe, it } from "node:test";

import {
  REQUIRED_PORTAL_TABLES,
  dumpPortalBackup,
  parseMysqlUrl,
  verifyPortalBackup,
} from "./portal-backup.mjs";

const tempDirs = [];
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "ovanite-backup-test-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop(), { recursive: true, force: true });
});

function fixtureSql({ omitTable, omitAuditColumn, omitMigrations = false, omitMigrationRows = false, omitDumpCompleted = false } = {}) {
  const tables = REQUIRED_PORTAL_TABLES.filter(table => table !== omitTable && table !== "__drizzle_migrations");
  const blocks = tables.map(table => {
    const columns = ["id"];
    if (table === "portal_audit_events") {
      for (const column of ["prevHash", "hash", "hashVersion"]) {
        if (column !== omitAuditColumn) columns.push(column);
      }
    }
    if (table === "portal_audit_chain_state") columns.push("tipHash");
    return `CREATE TABLE \`${table}\` (\n${columns.map(column => `  \`${column}\` varchar(64),`).join("\n")}\n  PRIMARY KEY (\`id\`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`;
  });
  if (!omitTable?.startsWith("__drizzle") && !omitMigrations) {
    blocks.push([
      "CREATE TABLE `__drizzle_migrations` (",
      "  `id` int NOT NULL,",
      "  `hash` varchar(255),",
      "  PRIMARY KEY (`id`)",
      ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;",
      ...(omitMigrationRows ? [] : ["INSERT INTO `__drizzle_migrations` VALUES (1,'0000',1700000000000);"]),
    ].join("\n"));
  }
  if (!omitDumpCompleted) {
    blocks.push("-- Dump completed on 2026-12-28  3:23:00");
  }
  return blocks.join("\n");
}

async function writeArchive(dir, sql, name = "portal.sql.gz") {
  const path = join(dir, name);
  await writeFile(path, gzipSync(Buffer.from(sql, "utf8")));
  const digest = createHash("sha256").update(await readFile(path)).digest("hex");
  await writeFile(`${path}.sha256`, `${digest}  ${name}\n`);
  return { path, digest };
}

describe("parseMysqlUrl", () => {
  it("extracts connection fields from a mysql:// URL", () => {
    const parsed = parseMysqlUrl("mysql://portal:secret%40value@db.example.test:3307/ovanite_portal?ssl=true");
    assert.equal(parsed.host, "db.example.test");
    assert.equal(parsed.port, "3307");
    assert.equal(parsed.database, "ovanite_portal");
    assert.equal(parsed.user, "portal");
    assert.equal(parsed.password, "secret@value");
  });

  it("rejects option-injection values and leading dashes without echoing credentials", () => {
    for (const value of [
      "mysql://--init-command=boom:supersecret@db.example.test/ovanite_portal",
      "mysql://portal:supersecret@db.example.test/--all-databases",
      ["mysql://portal", "supersecret@-h/ovanite_portal"].join(":"),
      "mysql://portal:supersecret@db.example.test/bad%20name",
    ]) {
      assert.throws(() => parseMysqlUrl(value), error => {
        assert.equal(String(error.message).includes("supersecret"), false);
        return true;
      });
    }
  });

  it("rejects invalid URLs without echoing credentials", () => {
    for (const value of ["", "postgres://user:supersecret@host/db", "mysql://user:supersecret@host/", "not a url"]) {
      assert.throws(() => parseMysqlUrl(value), error => {
        assert.equal(String(error.message).includes("supersecret"), false);
        return true;
      });
    }
  });
});

describe("verifyPortalBackup", () => {
  it("accepts a valid archive with a matching sidecar", async () => {
    const dir = await makeTempDir();
    const { path, digest } = await writeArchive(dir, fixtureSql());
    const result = await verifyPortalBackup(path);
    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.equal(result.sha256, digest);
    assert.equal(result.checksumSource, "sidecar");
    assert.equal(result.migrationsRecorded, true);
    assert.equal(result.tables.length, REQUIRED_PORTAL_TABLES.length);
  });

  it("reports checksumSource as argument when only --sha256 is supplied", async () => {
    const dir = await makeTempDir();
    const { path, digest } = await writeArchive(dir, fixtureSql());
    await rm(`${path}.sha256`);
    const result = await verifyPortalBackup(path, digest);
    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.equal(result.checksumSource, "argument");
  });

  it("rejects a corrupt sidecar even when --sha256 is provided", async () => {
    const dir = await makeTempDir();
    const { path, digest } = await writeArchive(dir, fixtureSql());
    await writeFile(`${path}.sha256`, "not-a-valid-sha256\n");
    const result = await verifyPortalBackup(path, digest);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(problem => problem.code === "checksum_invalid"));
  });

  it("rejects a checksum mismatch", async () => {
    const dir = await makeTempDir();
    const { path } = await writeArchive(dir, fixtureSql());
    const result = await verifyPortalBackup(path, "0".repeat(64));
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(problem => problem.code === "checksum_mismatch"));
  });

  it("rejects an archive without any checksum", async () => {
    const dir = await makeTempDir();
    const { path } = await writeArchive(dir, fixtureSql());
    await rm(`${path}.sha256`);
    const result = await verifyPortalBackup(path);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(problem => problem.code === "checksum_missing"));
  });

  it("rejects missing portal tables, audit-chain columns, migrations, or dump trailer", async () => {
    const dir = await makeTempDir();

    const missingTable = await writeArchive(dir, fixtureSql({ omitTable: "submissions" }), "missing-table.sql.gz");
    const missingTableResult = await verifyPortalBackup(missingTable.path);
    assert.equal(missingTableResult.ok, false);
    assert.ok(missingTableResult.problems.some(problem => problem.code === "missing_tables"));

    const missingColumn = await writeArchive(dir, fixtureSql({ omitAuditColumn: "prevHash" }), "missing-column.sql.gz");
    const missingColumnResult = await verifyPortalBackup(missingColumn.path);
    assert.equal(missingColumnResult.ok, false);
    assert.ok(missingColumnResult.problems.some(problem => problem.code === "missing_audit_columns"));

    const missingMigrations = await writeArchive(dir, fixtureSql({ omitMigrationRows: true }), "missing-migrations.sql.gz");
    const missingMigrationsResult = await verifyPortalBackup(missingMigrations.path);
    assert.equal(missingMigrationsResult.ok, false);
    assert.ok(missingMigrationsResult.problems.some(problem => problem.code === "missing_migrations"));

    const incompleteDump = await writeArchive(dir, fixtureSql({ omitDumpCompleted: true }), "incomplete.sql.gz");
    const incompleteResult = await verifyPortalBackup(incompleteDump.path);
    assert.equal(incompleteResult.ok, false);
    assert.ok(incompleteResult.problems.some(problem => problem.code === "dump_incomplete"));
  });

  it("enforces the uncompressed byte cap during verification", async () => {
    const dir = await makeTempDir();
    const { path, digest } = await writeArchive(dir, fixtureSql());
    const result = await verifyPortalBackup(path, digest, { maxUncompressedBytes: 64 });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(problem => problem.code === "backup_too_large"));
  });

  it("rejects a corrupt gzip archive even with a matching checksum", async () => {
    const dir = await makeTempDir();
    const path = join(dir, "corrupt.sql.gz");
    await writeFile(path, Buffer.from("not gzip data"));
    const digest = createHash("sha256").update(await readFile(path)).digest("hex");
    await writeFile(`${path}.sha256`, `${digest}  corrupt.sql.gz\n`);
    const result = await verifyPortalBackup(path);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some(problem => problem.code === "gzip_invalid"));
  });
});

describe("dumpPortalBackup", () => {
  it("streams mysqldump through gzip with TLS and minimal env, writes private files, and leaves existing parent permissions untouched", async () => {
    const dir = await makeTempDir();
    await chmod(dir, 0o755);
    const fixturePath = join(dir, "fixture.sql");
    await writeFile(fixturePath, fixtureSql());
    const argsLog = join(dir, "args.log");
    const envLog = join(dir, "env.log");
    const fakeDump = join(dir, "fake-mysqldump.sh");
    await writeFile(
      fakeDump,
      `#!/bin/sh\nif [ "$MYSQL_PWD" != "s3cr3t" ]; then echo "missing password env" >&2; exit 2; fi\nprintf '%s\\n' "$@" > "${argsLog}"\nenv > "${envLog}"\ncat "${fixturePath}"\n`,
    );
    await chmod(fakeDump, 0o755);

    const prevLeak = process.env.SHOULD_NOT_LEAK_TO_MYSQLDUMP;
    process.env.SHOULD_NOT_LEAK_TO_MYSQLDUMP = "secret-value";
    try {
      const existingOut = join(dir, "portal-existing-dir.sql.gz");
      const existingRes = await dumpPortalBackup({
        outPath: existingOut,
        databaseUrl: "mysql://portal:s3cr3t@127.0.0.1:3306/ovanite_portal",
        mysqldump: fakeDump,
      });
      assert.equal(existingRes.ok, true);
      assert.equal((await stat(dir)).mode & 0o777, 0o755);
    } finally {
      if (prevLeak === undefined) delete process.env.SHOULD_NOT_LEAK_TO_MYSQLDUMP;
      else process.env.SHOULD_NOT_LEAK_TO_MYSQLDUMP = prevLeak;
    }

    const argsText = await readFile(argsLog, "utf8");
    assert.match(argsText, /--ssl-mode=VERIFY_IDENTITY/);
    const envText = await readFile(envLog, "utf8");
    assert.equal(envText.includes("SHOULD_NOT_LEAK_TO_MYSQLDUMP"), false);

    const outPath = join(dir, "out", "portal-test.sql.gz");
    const result = await dumpPortalBackup({
      outPath,
      databaseUrl: "mysql://portal:s3cr3t@127.0.0.1:3306/ovanite_portal",
      mysqldump: fakeDump,
    });

    assert.equal(result.ok, true);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.equal(result.tables, REQUIRED_PORTAL_TABLES.length);
    assert.equal(JSON.stringify(result).includes("s3cr3t"), false);
    assert.equal((await stat(join(dir, "out"))).mode & 0o777, 0o700);
    assert.equal((await stat(outPath)).mode & 0o777, 0o600);
    assert.equal((await stat(`${outPath}.sha256`)).mode & 0o777, 0o600);
    const sidecar = await readFile(`${outPath}.sha256`, "utf8");
    assert.ok(sidecar.startsWith(result.sha256));

    const verified = spawnSync(process.execPath, ["scripts/portal-backup.mjs", "verify", outPath], { encoding: "utf8" });
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).ok, true);
  });

  it("rejects missing values for --out and --sha256 flags", () => {
    const missingOut = spawnSync(process.execPath, ["scripts/portal-backup.mjs", "dump", "--out"], { encoding: "utf8" });
    assert.equal(missingOut.status, 1);
    assert.match(missingOut.stderr, /--out/);

    const flagAsOut = spawnSync(process.execPath, ["scripts/portal-backup.mjs", "dump", "--out", "--force"], { encoding: "utf8" });
    assert.equal(flagAsOut.status, 1);
    assert.match(flagAsOut.stderr, /--out/);

    const missingSha = spawnSync(process.execPath, ["scripts/portal-backup.mjs", "verify", "x.sql.gz", "--sha256"], { encoding: "utf8" });
    assert.equal(missingSha.status, 1);
    assert.match(missingSha.stderr, /--sha256/);
  });

  it("refuses to overwrite an existing archive", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, "existing.sql.gz"), "x");
    await assert.rejects(
      () => dumpPortalBackup({
        outPath: join(dir, "existing.sql.gz"),
        databaseUrl: "mysql://portal:s3cr3t@127.0.0.1:3306/ovanite_portal",
        mysqldump: "/bin/false",
      }),
      /already exists/,
    );
  });

  it("removes the partial archive when mysqldump fails", async () => {
    const dir = await makeTempDir();
    const fakeDump = join(dir, "failing-mysqldump.sh");
    await writeFile(fakeDump, "#!/bin/sh\necho partial\nexit 3\n");
    await chmod(fakeDump, 0o755);
    const outPath = join(dir, "portal-failed.sql.gz");
    await assert.rejects(
      () => dumpPortalBackup({
        outPath,
        databaseUrl: "mysql://portal:s3cr3t@127.0.0.1:3306/ovanite_portal",
        mysqldump: fakeDump,
      }),
      /exited with code 3/,
    );
    await assert.rejects(() => stat(outPath), { code: "ENOENT" });
  });
});
