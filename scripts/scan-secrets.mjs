#!/usr/bin/env node
/**
 * Release gate: refuse a repository that would publish a secret or personal data.
 *
 * The remote for this project is publicly readable, so anything committed is
 * world-readable forever. This check covers the three ways material leaks:
 *
 *   1. a forbidden path is tracked now or was tracked at any point
 *      (`.secrets/`, an export folder, `.env`, a key file);
 *   2. a known secret value appears in the worktree, in any commit on any ref,
 *      or in any path that was ever tracked;
 *   3. a credential-shaped string is committed, even if nobody told this script
 *      its value.
 *
 * Only labels, paths and commit ids are printed — never the matched text — so
 * running the gate cannot itself leak the thing it is protecting.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Paths that must never be tracked. `.env.example`-style templates and SSH
 * public keys (`*.pub`) stay allowed because they document the contract without
 * holding private material.
 */
export const FORBIDDEN_PATH_PATTERNS = [
  { label: "secret-directory", pattern: /(^|\/)\.secrets(\/|$)/i },
  { label: "export-directory", pattern: /(^|\/)intake-export(\/|$)/i },
  { label: "dfx-identity", pattern: /(^|\/)\.dfx\/identity(\/|$)/i },
  { label: "dev-vars", pattern: /(^|\/)\.dev\.vars(\.|$)/i },
  { label: "dotenv", pattern: /(^|\/)\.env$/i },
  { label: "dotenv-value", pattern: /(^|\/)\.env\.(?!example$|sample$|template$)/i },
  { label: "credential-store", pattern: /(^|\/)(\.npmrc|\.pgpass|\.netrc)$/i },
  { label: "credential-file", pattern: /(^|\/)credentials\.json(\.bak)?$/i },
  { label: "service-account", pattern: /(^|\/)service-account[^/]*\.json(\.bak)?$/i },
  { label: "private-key", pattern: /(^|\/)id_(rsa|ed25519|ecdsa|dsa)([^/]*)$/i, allowPublicKey: true },
  { label: "key-file", pattern: /\.(pem|key|p12|pfx|ppk|jks|kdbx)(\.bak)?$/i },
];

/** Credential shapes worth failing on even when their value is unknown. */
export const CREDENTIAL_PATTERNS = [
  // The header alone is not key material: a private key always carries base64
  // body lines, so requiring some keeps a documentation placeholder from
  // becoming a permanent finding while a real key still matches.
  {
    label: "private-key-block",
    pattern: /-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]{0,256}[A-Za-z0-9+/=]{24,}/,
  },
  {
    label: "pgp-private-key",
    pattern: /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]{0,256}[A-Za-z0-9+/=]{24,}/,
  },
  { label: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { label: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: "anthropic-key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { label: "openai-key", pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{24,}/ },
  { label: "resend-key", pattern: /\bre_[A-Za-z0-9_]{24,}/ },
  { label: "stripe-key", pattern: /\b(?:sk_live_|rk_live_|whsec_)[A-Za-z0-9]{20,}/ },
  { label: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: "supabase-key", pattern: /\b(?:sbp_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{20,})/ },
  { label: "cloudflare-token", pattern: /\b(?:cfut_|cfoa_|cfat_)[A-Za-z0-9_-]{20,}/ },
  { label: "slack-token", pattern: /\b(?:xox[baprs]-[A-Za-z0-9-]{10,}|xoxe\.[A-Za-z0-9.-]{10,}|xapp-[A-Za-z0-9-]{10,})/ },
  { label: "slack-webhook", pattern: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{16,}/ },
  { label: "discord-webhook", pattern: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/ },
  { label: "r2-endpoint", pattern: /https?:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com\b/i },
  { label: "bearer-literal", pattern: /Bearer\s+[A-Za-z0-9._+/=-]{24,}/i },
  { label: "basic-auth-header", pattern: /Authorization\s*:\s*Basic\s+[A-Za-z0-9+/=]{12,}/i },
  {
    label: "database-url-password",
    pattern:
      /\b(?:postgres(?:ql)?|mysql2?|mongodb(?:\+srv)?):\/\/(?!user:(?:pass|secret)@(?:10\.0\.0\.5|db\.internal)(?:[/?#'"`:\s]|$)|root:hunter2@db\.internal(?:[/?#'"`:\s]|$))[^:\s/'"`]+:[^@\s/'"`]+@(?!localhost(?::\d+)?(?:[/?#'"`\s]|$)|127\.0\.0\.1(?::\d+)?(?:[/?#'"`\s]|$)|host(?:[/?#'"`\s:]|$)|db(?:[/?#'"`\s:]|$)|[^@\s/'"`]*\.(?:invalid|test|example)(?::\d+)?(?:[/?#'"`\s]|$)|example\.(?:com|org|net)(?::\d+)?(?:[/?#'"`\s]|$))(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)/i,
  },
  { label: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./ },
];

export function isForbiddenPath(path) {
  for (const { label, pattern, allowPublicKey } of FORBIDDEN_PATH_PATTERNS) {
    if (!pattern.test(path)) continue;
    if (allowPublicKey && /(^|\/)id_(?:rsa|ed25519|ecdsa|dsa)\.pub$/i.test(path)) continue;
    return label;
  }
  return null;
}

export function findCredentialShapes(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  return CREDENTIAL_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(
    ({ label }) => label,
  );
}

function gitBuffer(cwd, args, input) {
  return execFileSync("git", args, {
    cwd,
    input,
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
  });
}

/**
 * Walks a `git cat-file --batch` stream. Blobs come back as raw bytes so a
 * binary file cannot be mis-decoded into a false negative, and non-blob
 * payloads are always framed strictly so commit/tree/tag content cannot spoof
 * batch headers or loop backwards.
 */
function* parseBatch(buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const newline = buffer.indexOf(0x0a, offset);
    if (newline === -1) {
      throw new Error("Malformed git cat-file --batch output: missing header terminator.");
    }
    const header = buffer.toString("utf8", offset, newline);
    offset = newline + 1;
    const parts = header.split(" ");
    const [sha, type, sizeText] = parts;
    if (type === "missing") continue;
    if (parts.length !== 3 || !/^\d+$/.test(sizeText ?? "")) {
      throw new Error(`Malformed git cat-file --batch header for ${sha || "unknown"}.`);
    }
    const size = Number(sizeText);
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > buffer.length) {
      throw new Error(`Malformed or truncated git cat-file --batch payload for ${sha || "unknown"}.`);
    }
    const body = buffer.subarray(offset, offset + size);
    offset += size;
    if (offset < buffer.length) {
      if (buffer[offset] !== 0x0a) {
        throw new Error(`Malformed git cat-file --batch terminator for ${sha || "unknown"}.`);
      }
      offset += 1;
    }
    if (type === "blob" || type === "commit" || type === "tag") {
      yield { sha, type, body };
    }
  }
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/**
 * Scans a repository. Returns `{ findings, scanned }`; an empty `findings`
 * array means the release is safe to publish as far as this check can tell.
 */
export function scanRepository({ cwd = process.cwd(), needles = [] } = {}) {
  const findings = [];
  const scanned = {
    trackedPaths: 0,
    historicalPaths: 0,
    blobs: 0,
    needles: 0,
  };

  const tracked = git(cwd, ["ls-files", "-z"])
    .split("\0")
    .filter(Boolean);
  scanned.trackedPaths = tracked.length;
  for (const path of tracked) {
    const label = isForbiddenPath(path);
    if (label) findings.push({ kind: "tracked-path", label, path });
  }

  // Every path ever reachable from any ref, so a file that was committed and
  // later deleted is still reported. With `-z`, git emits `<sha>\0path=<path>\0`.
  const tokens = git(cwd, ["rev-list", "--objects", "--all", "-z"])
    .split("\0")
    .filter(Boolean);
  const objects = [];
  for (const token of tokens) {
    if (token.startsWith("path=") && objects.length > 0 && objects[objects.length - 1].path === null) {
      objects[objects.length - 1].path = token.slice(5);
    } else if (/^[a-f0-9]{40,64}$/i.test(token)) {
      objects.push({ sha: token, path: null });
    }
  }
  const pathsBySha = new Map();
  const recordPath = (sha, path) => {
    if (!sha || !path) return;
    const known = pathsBySha.get(sha);
    if (known) known.add(path);
    else pathsBySha.set(sha, new Set([path]));
  };
  for (const { sha, path } of objects) recordPath(sha, path);

  // `git rev-list --objects` emits each blob SHA only once; scan tracked stage
  // entries and commit tree deltas so every path sharing a blob SHA is reported.
  const staged = git(cwd, ["ls-files", "-z", "--stage"]).split("\0").filter(Boolean);
  for (const entry of staged) {
    const tab = entry.indexOf("\t");
    if (tab === -1) continue;
    const meta = entry.slice(0, tab).split(/\s+/);
    const sha = meta[1];
    const path = entry.slice(tab + 1);
    recordPath(sha, path);
  }
  const rawTokens = git(cwd, ["log", "--all", "--root", "-m", "--no-renames", "--pretty=format:", "--raw", "--no-abbrev", "-z"]).split("\0");
  for (let index = 0; index < rawTokens.length; index += 1) {
    const meta = rawTokens[index].trim();
    if (!meta.startsWith(":")) continue;
    const path = rawTokens[index + 1];
    index += 1;
    const parts = meta.split(/\s+/);
    const dstSha = parts[3];
    if (dstSha && !/^0+$/.test(dstSha)) recordPath(dstSha, path);
  }

  const historical = [...new Set([...objects.map(({ path }) => path).filter(Boolean), ...[...pathsBySha.values()].flatMap((set) => [...set])])];
  scanned.historicalPaths = historical.length;
  for (const path of historical) {
    const label = isForbiddenPath(path);
    if (label) findings.push({ kind: "historical-path", label, path });
  }

  // Active known values are searched as raw byte buffers inside the single
  // cat-file --batch pass (plus UTF-16LE/BE forms when NUL bytes are present),
  // so binary/UTF-16 blobs are covered and git errors fail closed.
  const activeNeedles = needles
    .filter((value) => typeof value === "string" && value.length >= 6)
    .map((value) => {
      const utf16le = Buffer.from(value, "utf16le");
      const utf16be = Buffer.from(utf16le);
      utf16be.swap16();
      return { utf8: Buffer.from(value, "utf8"), utf16le, utf16be };
    });
  scanned.needles = activeNeedles.length;

  const blobs = [...new Set(objects.map(({ sha }) => sha))];
  if (blobs.length > 0) {
    const batch = gitBuffer(cwd, ["cat-file", "--batch"], `${blobs.join("\n")}\n`);
    scanned.blobs = blobs.length;
    for (const { sha, body } of parseBatch(batch)) {
      const paths = pathsBySha.has(sha) ? [...pathsBySha.get(sha)] : [sha];
      const text = body.toString("utf8");
      const hasNul = body.includes(0);
      let altTexts = null;
      if (hasNul) {
        const le = body.subarray(0, body.length - (body.length % 2)).toString("utf16le");
        const beBuf = Buffer.from(body.subarray(0, body.length - (body.length % 2)));
        beBuf.swap16();
        altTexts = [le, beBuf.toString("utf16le")];
      }
      for (const { label, pattern } of CREDENTIAL_PATTERNS) {
        if (pattern.test(text) || (altTexts && altTexts.some((sample) => pattern.test(sample)))) {
          for (const path of paths) {
            findings.push({ kind: "credential-shape", label, path });
          }
        }
      }
      if (
        activeNeedles.some(
          (needle) =>
            body.includes(needle.utf8) ||
            (hasNul && (body.includes(needle.utf16le) || body.includes(needle.utf16be))),
        )
      ) {
        for (const path of paths) {
          findings.push({ kind: "known-value", label: "committed-secret", path });
        }
      }
    }
  }

  return { findings, scanned };
}

function parseArguments(argv) {
  const needles = [];
  let needlesFile;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const readValue = (allowLeadingDash = false) => {
      const next = argv[index + 1];
      if (next === undefined || (!allowLeadingDash && next.startsWith("--"))) {
        throw new Error(`Missing value for ${flag}`);
      }
      index += 1;
      return next;
    };
    if (flag === "--needle") {
      needles.push(readValue(true));
    } else if (flag.startsWith("--needle=")) {
      const value = flag.slice("--needle=".length);
      if (!value) throw new Error("Missing value for --needle");
      needles.push(value);
    } else if (flag === "--needles-file") {
      needlesFile = readValue(false);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return { needles, needlesFile };
}

async function main() {
  const { needles, needlesFile } = parseArguments(process.argv.slice(2));
  if (needlesFile) {
    const { readFile } = await import("node:fs/promises");
    const content = await readFile(needlesFile, "utf8");
    needles.push(...content.split("\n").map((line) => line.trim()));
  }

  const { findings, scanned } = scanRepository({ needles });
  console.log(
    `Scanned ${scanned.trackedPaths} tracked paths, ${scanned.historicalPaths} historical paths, ${scanned.blobs} blobs and ${scanned.needles} known value(s).`,
  );

  if (findings.length === 0) {
    console.log("No secret or forbidden path found. Safe to publish.");
    return;
  }

  console.error(`Found ${findings.length} finding(s):`);
  for (const finding of findings) {
    console.error(
      `  ${finding.kind} ${finding.label} ${finding.commit ?? finding.path}`,
    );
  }
  console.error("Nothing was printed verbatim: fix the source, then re-run.");
  process.exitCode = 1;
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
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
