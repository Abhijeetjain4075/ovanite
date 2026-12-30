#!/usr/bin/env node
/**
 * Reads what users submitted: lists records, downloads them with their
 * attachments, extracts archives and packages a submission to hand to a reviewer.
 *
 * The intake service keeps records in D1 and files in R2 and exposes them only
 * through its token-protected operator routes. This script is the operator side
 * of that contract: it needs `INTAKE_ADMIN_TOKEN` and nothing else, and never
 * prints the token.
 *
 * Extraction is deliberately conservative (see `archive.mjs`): an entry may not
 * escape its folder, links are refused, and size and count are capped. A file
 * that cannot be extracted is reported next to the untouched original instead of
 * failing the whole export.
 *
 * Everything is written mode 0600 inside 0700 folders because submissions are
 * personal data; `intake-export/` is ignored by git and must never be served.
 */
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, parse as parsePath, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { createSupabaseMirror } from "../src/mirror-supabase.js";
import { DEFAULT_LIMITS, createZip, extractArchive, sanitizeDisplayText } from "./archive.mjs";

export const DEFAULT_ORIGIN = "https://ovanite-intake-gn5iks.freebuff.site";
export const MIN_TOKEN_LENGTH = 32;
const MAX_OFFSET = 100_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Validates that the operator origin uses HTTPS (or loopback HTTP with explicit opt-in). */
export function normalizeOrigin(
  origin = DEFAULT_ORIGIN,
  { allowLocalHttp = false } = {},
) {
  const parsed = new URL(String(origin));
  if (parsed.username || parsed.password) {
    throw new Error("Origin must not include embedded credentials.");
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback =
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:" && allowLocalHttp && isLoopback) {
    return parsed.origin;
  }
  throw new Error(
    `Refusing non-HTTPS origin "${origin}". Pass --allow-local-http only for local loopback testing.`,
  );
}

/** Keeps a stored name safe as a single path segment under the export folder. */
export function safeFileName(name) {
  const raw = typeof name === "string" ? name : "";
  const base = raw.split(/[\\/]/).pop() ?? "";
  let cleaned = base
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069";]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") return "attachment";
  if (cleaned.length > 120) {
    cleaned = cleaned.slice(cleaned.length - 120).replace(/[. ]+$/g, "") || "attachment";
  }
  if (WINDOWS_RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  return cleaned;
}

function disambiguateFileName(name, usedLower) {
  const base = safeFileName(name);
  if (!usedLower.has(base.toLowerCase())) {
    usedLower.add(base.toLowerCase());
    return base;
  }
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${stem}-${index}${ext}`;
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase());
      return candidate;
    }
  }
  throw new Error(`Could not produce a unique export file name for "${base}".`);
}

function resolveInsideRoot(root, ...parts) {
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, ...parts);
  if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error(`Refusing to write outside export root: "${parts.join("/")}".`);
  }
  return target;
}

function requireUuid(value, label = "submission id") {
  const text = String(value ?? "");
  if (!UUID_PATTERN.test(text)) {
    throw new Error(`Invalid ${label} returned by server: expected a UUID.`);
  }
  return text;
}

/**
 * Folders whose contents are published or version-controlled.
 *
 * Writing submissions there would put personal data on the web or into git, so
 * the tool refuses rather than trusting the operator to notice.
 */
const FORBIDDEN_OUTPUT_SEGMENTS = new Set([
  ".git",
  "node_modules",
  "public",
  "dist",
  "build",
  "out",
]);

export function assertSafeOutputDir(path) {
  const segments = resolve(path).split(sep).filter(Boolean);
  const offending = segments.find((segment) =>
    FORBIDDEN_OUTPUT_SEGMENTS.has(segment.toLowerCase()),
  );
  if (offending) {
    throw new Error(
      `Refusing to write submissions into "${path}": "${offending}" is a published or generated folder. ` +
        "Choose a folder outside the site's public assets and the repository's build output.",
    );
  }
}

function requireToken(token) {
  if (typeof token !== "string" || token.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `An operator token of at least ${MIN_TOKEN_LENGTH} characters is required.`,
    );
  }
}

async function readJson(response, what) {
  if (response.status === 401) {
    throw new Error(
      `The intake service rejected the operator token (401) while reading ${what}. ` +
        "Rotate INTAKE_ADMIN_TOKEN and set the same value on the service.",
    );
  }
  if (!response.ok) {
    throw new Error(`Reading ${what} failed with HTTP ${response.status}.`);
  }
  return response.json();
}

/** The stored records, newest first, without any attachment content. */
export async function listSubmissions({
  origin = DEFAULT_ORIGIN,
  allowLocalHttp = false,
  token,
  fetcher = fetch,
  limit = 200,
  offset = 0,
} = {}) {
  requireToken(token);
  const base = normalizeOrigin(origin, { allowLocalHttp });
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 200)));
  const safeOffset = Math.min(MAX_OFFSET, Math.max(0, Math.trunc(Number(offset) || 0)));
  const listing = await readJson(
    await fetcher(
      `${base}/api/intake?limit=${encodeURIComponent(String(safeLimit))}&offset=${encodeURIComponent(String(safeOffset))}`,
      {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
        redirect: "error",
      },
    ),
    "the submission list",
  );
  return Array.isArray(listing?.rows) ? listing.rows : [];
}

async function listAllSubmissions({
  origin,
  allowLocalHttp = false,
  token,
  fetcher = fetch,
  pageSize = 200,
} = {}) {
  const safePageSize = Math.min(200, Math.max(1, Math.trunc(Number(pageSize) || 200)));
  const rows = [];
  for (let offset = 0; ; ) {
    if (offset > MAX_OFFSET) {
      throw new Error(
        `Listing reached the server's offset limit (${MAX_OFFSET}). Not every submission was read.`,
      );
    }
    const page = await listSubmissions({
      origin,
      allowLocalHttp,
      token,
      fetcher,
      limit: safePageSize,
      offset,
    });
    if (page.length === 0) break;
    rows.push(...page);
    offset += page.length;
    if (page.length < safePageSize) break;
  }
  return rows;
}

/**
 * Copies every stored submission into the Supabase mirror.
 *
 * The mirror is a copy, so this is a replay, not a migration: each record is
 * upserted by id, each object is written with `x-upsert`, and a second run
 * changes nothing. It is the repair path for the windows when Supabase was
 * paused, unreachable or over its free-plan storage ceiling.
 *
 * `mirror` is injected so the whole walk is testable without a network.
 */
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const SAFE_OBJECT_KEY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function validateObjectKey(rawKey) {
  const key = String(rawKey ?? "");
  if (!key || key.length > 512 || key.startsWith("/") || key.includes("\\")) {
    throw new Error("Refusing attachment with invalid objectKey.");
  }
  const parts = key.split("/");
  if (parts.length < 2) {
    throw new Error("Refusing attachment with unexpected objectKey layout.");
  }
  for (const part of parts) {
    if (!part || part === "." || part === ".." || !SAFE_OBJECT_KEY_SEGMENT.test(part)) {
      throw new Error("Refusing attachment with unsafe objectKey segment.");
    }
  }
  return key;
}

function safeContentType(rawType) {
  const cleaned = String(rawType ?? "").split(";", 1)[0].trim().toLowerCase();
  if (/^(?:application|text|image)\/[a-z0-9][a-z0-9.+-]*$/.test(cleaned)) {
    return cleaned;
  }
  return "application/octet-stream";
}

async function readResponseBytesBounded(response, maxBytes, label) {
  const declared = Number(response.headers?.get?.("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Attachment ${label} exceeds the ${maxBytes}-byte download limit.`);
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Attachment ${label} exceeds the ${maxBytes}-byte download limit.`);
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Attachment ${label} exceeds the ${maxBytes}-byte download limit.`);
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return merged;
}

export async function syncMirror({
  origin = DEFAULT_ORIGIN,
  allowLocalHttp = false,
  token,
  mirror,
  fetcher = fetch,
  pageSize = 100,
  log = () => {},
} = {}) {
  requireToken(token);
  if (!mirror || typeof mirror.store !== "function") {
    throw new Error("A Supabase mirror is required to sync.");
  }

  const base = normalizeOrigin(origin, { allowLocalHttp });
  const safePageSize = Math.min(200, Math.max(1, Math.trunc(Number(pageSize) || 100)));
  const authorization = { authorization: `Bearer ${token}`, accept: "application/json" };
  const totals = { records: 0, files: 0, objects: 0, bytes: 0, skipped: [] };

  for (let offset = 0; ; ) {
    if (offset > MAX_OFFSET) {
      throw new Error(
        `Mirror sync reached the server's offset limit (${MAX_OFFSET}). Not every submission was mirrored.`,
      );
    }
    const page = await listSubmissions({
      origin: base,
      allowLocalHttp,
      token,
      fetcher,
      limit: safePageSize,
      offset,
    });
    if (page.length === 0) break;
    for (const row of page) {
      const reference = String(row.id ?? "");
      if (!UUID_PATTERN.test(reference)) {
        throw new Error(`Refusing submission with non-UUID reference "${sanitizeDisplayText(reference)}".`);
      }
      const listing = await readJson(
        await fetcher(
          `${base}/api/files?submission=${encodeURIComponent(reference)}`,
          { headers: authorization, cache: "no-store", redirect: "error" },
        ),
        `the attachments of ${reference}`,
      );
      const files = Array.isArray(listing?.files) ? listing.files : [];

      const objects = [];
      const rows = [];
      for (const file of files) {
        const fileId = String(file.id ?? "");
        if (!UUID_PATTERN.test(fileId)) {
          throw new Error(`Refusing attachment with non-UUID id for ${reference}.`);
        }
        const objectKey = validateObjectKey(file.objectKey);
        const contentType = safeContentType(file.contentType);
        const response = await fetcher(
          `${base}/api/files/${encodeURIComponent(fileId)}`,
          { headers: { authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error" },
        );
        if (!response.ok) {
          throw new Error(
            `Downloading ${sanitizeDisplayText(file.name)} of ${reference} failed with HTTP ${response.status}.`,
          );
        }
        const bytes = await readResponseBytesBounded(
          response,
          MAX_DOWNLOAD_BYTES,
          sanitizeDisplayText(file.name ?? fileId),
        );
        const actualDigest = createHash("sha256").update(bytes).digest("hex");
        const expectedDigest = String(file.digest ?? "").trim().toLowerCase();
        if (expectedDigest && !/^[0-9a-f]{64}$/.test(expectedDigest)) {
          throw new Error(`Attachment ${fileId} of ${reference} has a malformed digest.`);
        }
        if (expectedDigest && expectedDigest !== actualDigest) {
          throw new Error(`Attachment ${fileId} of ${reference} failed SHA-256 verification.`);
        }
        objects.push({
          key: objectKey,
          bytes,
          contentType,
        });
        rows.push({
          id: fileId,
          submissionId: reference,
          objectKey,
          name: sanitizeDisplayText(file.name ?? "attachment"),
          size: bytes.byteLength,
          contentType,
          digest: expectedDigest || actualDigest,
          createdAt: String(file.createdAt ?? row.created_at ?? row.createdAt),
          reviewStatus: file.reviewStatus ?? "pending",
          reviewedAt: file.reviewedAt ?? null,
        });
      }

      const result = await mirror.store({
        record: {
          id: reference,
          kind: row.kind,
          name: row.name,
          email: row.email,
          message: row.message ?? null,
          note: row.note ?? null,
          project: row.project ?? null,
          stack: row.stack ?? null,
          repository: row.repository ?? null,
          status: row.status ?? null,
          dedupeHash: null,
          createdAt: row.created_at ?? row.createdAt,
          sourceOrigin: row.source_origin ?? null,
          requestId: null,
          reviewStatus: row.review_status ?? row.reviewStatus ?? "pending",
          reviewedAt: row.reviewed_at ?? row.reviewedAt ?? null,
        },
        files: rows,
        objects,
      });

      totals.records += 1;
      totals.files += rows.length;
      totals.objects += Number(result?.uploaded ?? objects.length);
      totals.bytes += Number(result?.bytes ?? 0);
      if (Array.isArray(result?.skipped)) totals.skipped.push(...result.skipped);
      log(`  mirrored ${reference}  ${rows.length} attachment(s)`);
    }
    offset += page.length;
    if (page.length < safePageSize) break;
  }

  return totals;
}

async function assertNoSymlinkAncestors(targetDir) {
  const absolute = resolve(targetDir);
  const { root } = parsePath(absolute);
  const relativeParts = absolute.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const part of relativeParts) {
    current = join(current, part);
    const info = await lstat(current).catch((error) =>
      error?.code === "ENOENT" ? null : Promise.reject(error),
    );
    if (!info) break;
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`Refusing to write inside non-directory or symlink: "${current}".`);
    }
  }
}

async function writePrivateFile(path, data) {
  const parent = dirname(resolve(path));
  await assertNoSymlinkAncestors(parent);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(parent);
  const resolvedParent = await realpath(parent);
  if (resolvedParent !== parent) {
    throw new Error(`Refusing to write through redirected directory: "${parent}".`);
  }
  const existing = await lstat(path).catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
  if (existing?.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink: "${path}".`);
  }
  const tempPath = `${path}.${process.pid}.${Date.now()}.partial`;
  try {
    await writeFile(tempPath, data, { mode: 0o600, flag: "wx" });
    await chmod(tempPath, 0o600);
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Attachment count per submission, newest first.
 *
 * The list route returns records only, so the count comes from the attachment
 * route the operator already has access to; a service that does not expose it
 * leaves the count `null` (shown as `?`) instead of failing the whole listing.
 * Requests run a few at a time so 200 records do not become 200 round trips in
 * series, while the output stays in the same order as the listing.
 */
async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await worker(items[index], index);
      }
    },
  );
  await Promise.all(lanes);
  return results;
}

export async function listSubmissionsWithCounts({
  origin = DEFAULT_ORIGIN,
  allowLocalHttp = false,
  token,
  fetcher = fetch,
  limit = 200,
  rows,
  concurrency = 4,
} = {}) {
  const base = normalizeOrigin(origin, { allowLocalHttp });
  const listing =
    rows ?? (await listAllSubmissions({ origin: base, allowLocalHttp, token, fetcher, pageSize: limit }));

  return mapWithConcurrency(listing, concurrency, async (row) => {
    const reference = String(row.id ?? "");
    for (const key of ["attachments", "fileCount", "attachmentCount"]) {
      if (Number.isInteger(row[key])) return { ...row, attachments: row[key] };
    }
    const response = await fetcher(
      `${base}/api/files?submission=${encodeURIComponent(reference)}`,
      {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
        redirect: "error",
      },
    );
    // A store without object support answers 503; that is "unknown", not zero.
    if (response.status === 503 || response.status === 404) {
      return { ...row, attachments: null };
    }
    const body = await readJson(response, `the attachments of ${reference}`);
    return {
      ...row,
      attachments: Array.isArray(body?.files) ? body.files.length : null,
    };
  });
}

/**
 * Downloads every stored submission, optionally extracting archives and building
 * a share bundle per submission.
 *
 * Returns `{ count, outDir, submissions }` where each submission carries the
 * stored row, the relative path of every attachment and, when asked for, the
 * extraction result and bundle path.
 */
export async function exportSubmissions({
  origin = DEFAULT_ORIGIN,
  allowLocalHttp = false,
  token,
  outDir,
  fetcher = fetch,
  limit = 200,
  extract = false,
  bundle = false,
  limits = DEFAULT_LIMITS,
  log = () => {},
} = {}) {
  requireToken(token);
  if (!outDir) throw new Error("An output directory is required.");
  assertSafeOutputDir(outDir);

  const base = normalizeOrigin(origin, { allowLocalHttp });
  const authorization = { authorization: `Bearer ${token}` };
  const rows = await listAllSubmissions({
    origin: base,
    allowLocalHttp,
    token,
    fetcher,
    pageSize: limit,
  });

  const root = resolve(outDir);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error(`Refusing to export into non-directory or symlink: "${root}".`);
  }
  await chmod(root, 0o700);
  const submissionsPath = resolveInsideRoot(root, "submissions.json");
  await writePrivateFile(
    submissionsPath,
    `${JSON.stringify(rows, null, 2)}\n`,
  );
  log(`Wrote ${rows.length} submission(s) to ${submissionsPath}`);

  const exported = [];
  for (const row of rows) {
    const reference = requireUuid(row.id, "submission id");
    const files = await readJson(
      await fetcher(
        `${base}/api/files?submission=${encodeURIComponent(reference)}`,
        { headers: authorization, cache: "no-store", redirect: "error" },
      ),
      `the attachments of ${reference}`,
    );

    const written = [];
    const downloaded = [];
    const usedNames = new Set();
    for (const file of Array.isArray(files?.files) ? files.files : []) {
      const response = await fetcher(
        `${base}/api/files/${encodeURIComponent(String(file.id))}`,
        { headers: authorization, cache: "no-store", redirect: "error" },
      );
      if (!response.ok) {
        throw new Error(
          `Downloading ${sanitizeDisplayText(file.name)} of ${reference} failed with HTTP ${response.status}.`,
        );
      }
      const bytes = await readResponseBytesBounded(
        response,
        MAX_DOWNLOAD_BYTES,
        sanitizeDisplayText(file.name ?? file.id),
      );
      const actualDigest = createHash("sha256").update(bytes).digest("hex");
      const expectedDigest =
        typeof file.digest === "string" ? file.digest.trim().toLowerCase() : "";
      if (expectedDigest && actualDigest !== expectedDigest) {
        throw new Error(
          `SHA-256 mismatch for ${sanitizeDisplayText(file.name ?? file.id)} of ${reference}.`,
        );
      }
      const name = disambiguateFileName(file.name, usedNames);
      const relative = join("attachments", reference, name);
      await writePrivateFile(resolveInsideRoot(root, relative), bytes);
      const saved = {
        name: file.name,
        size: bytes.length,
        digest: actualDigest,
        path: relative,
      };
      downloaded.push({ name, bytes });

      if (extract) {
        try {
          const result = extractArchive(file.name, bytes, limits);
          const folder =
            result.entries.length > 0
              ? join("attachments", reference, "extracted", name)
              : null;
          if (folder) {
            for (const entry of result.entries) {
              await writePrivateFile(
                resolveInsideRoot(root, folder, entry.path),
                entry.data,
              );
            }
          }
          saved.extracted = {
            format: result.format,
            files: result.entries.length,
            path: folder,
            ...(result.notices.length > 0 ? { notices: result.notices } : {}),
          };
          // An entry that was understood but is not a file is named here: the
          // operator must not assume the archive held nothing else.
          for (const notice of result.notices) {
            log(`  ! ${name}: ${notice.path} — ${notice.reason}`);
          }
        } catch (error) {
          saved.extractionError =
            error instanceof Error ? error.message : String(error);
          log(`  ! ${file.name}: ${saved.extractionError}`);
        }
      }

      written.push(saved);
    }

    let bundlePath = null;
    if (bundle) {
      const archive = createZip([
        {
          path: "submission.json",
          data: Buffer.from(`${JSON.stringify(row, null, 2)}\n`),
        },
        ...downloaded.map((file) => ({
          path: `attachments/${file.name}`,
          data: file.bytes,
        })),
      ]);
      bundlePath = join("share", `${reference}.zip`);
      await writePrivateFile(resolveInsideRoot(root, bundlePath), archive);
    }

    exported.push({
      id: reference,
      kind: row.kind,
      createdAt: row.created_at ?? row.createdAt ?? null,
      name: row.name,
      email: row.email,
      project: row.project ?? null,
      attachments: written,
      ...(bundlePath ? { bundle: bundlePath } : {}),
    });
    log(
      `  ${reference}  ${row.kind ?? "?"}  ${written.length} attachment(s)` +
        (bundlePath ? `  → ${bundlePath}` : ""),
    );
  }

  return { count: rows.length, outDir: root, submissions: exported };
}

function argument(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Option ${name} requires a value.`);
  }
  return value;
}

function printTable(rows) {
  if (rows.length === 0) {
    console.log("No submissions are stored.");
    return;
  }
  const cell = (value, width) =>
    sanitizeDisplayText(value).replace(/\s+/g, " ").slice(0, width);
  const files = (count) =>
    count === null || count === undefined ? "?" : String(count);
  console.log(
    [
      cell("reference", 36),
      cell("received (UTC)", 20),
      cell("kind", 11),
      cell("files", 5),
      cell("name", 20),
      cell("email", 28),
      cell("project", 24),
    ].join("  "),
  );
  for (const row of rows) {
    console.log(
      [
        cell(row.id, 36),
        cell(row.created_at ?? row.createdAt, 20),
        cell(row.kind, 11),
        cell(files(row.attachments), 5),
        cell(row.name, 20),
        cell(row.email, 28),
        cell(row.project, 24),
      ].join("  "),
    );
  }
  const withFiles = rows.filter((row) => (row.attachments ?? 0) > 0).length;
  console.log(
    `\n${rows.length} submission(s), ${withFiles} with attachments.` +
      (rows.some((row) => row.attachments === null)
        ? " A `?` means the count could not be read."
        : ""),
  );
}

function megabytes(bytes) {
  return `${(Number(bytes || 0) / (1024 * 1024)).toFixed(1)} MB`;
}

function printStatus(status) {
  const mirror = status?.mirror ?? { configured: false };
  console.log(`store        ${status?.store ?? "unknown"}`);
  console.log(`submissions  ${status?.submissions ?? "?"}`);
  console.log(`attachments  ${status?.attachments ?? "?"}`);
  if (!mirror.configured) {
    console.log("mirror       not configured");
    return;
  }
  if (!mirror.reachable) {
    console.log(
      "mirror       unreachable — submissions are still stored; run --sync once it is back",
    );
    return;
  }
  const percent = mirror.quotaBytes
    ? Math.round((Number(mirror.bytes ?? 0) / mirror.quotaBytes) * 100)
    : null;
  console.log(
    `mirror       ok · ${mirror.records ?? "?"} records · ${mirror.files ?? "?"} files · ` +
      `${megabytes(mirror.bytes)} of ${megabytes(mirror.quotaBytes)}` +
      (percent === null ? "" : ` (${percent}%)`),
  );
  console.log(`pending      ${mirror.pending ?? "unknown"} record(s) still to copy`);
  if ((mirror.pending ?? 0) > 0) {
    console.log("             run --sync to copy them");
  }
  if (percent !== null && percent >= 90) {
    console.log(
      "             the free plan's 1 GB includes this copy: purge old submissions or move to a paid plan before it fills",
    );
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const outDir = argument(argv, "--out") ?? "./intake-export";
  const origin =
    argument(argv, "--origin") ?? process.env.INTAKE_API_ORIGIN ?? DEFAULT_ORIGIN;
  const tokenFile = argument(argv, "--token-file");

  const token = tokenFile
    ? (await readFile(tokenFile, "utf8")).trim()
    : (process.env.INTAKE_ADMIN_TOKEN ?? "").trim();

  if (!token) {
    throw new Error(
      "Set INTAKE_ADMIN_TOKEN, or pass --token-file <path>. The service returns 404 " +
        "for the operator routes until the same token is configured there.",
    );
  }

  if (argv.includes("--list")) {
    printTable(await listSubmissionsWithCounts({ origin, token }));
    return;
  }

  const allowLocalHttp = argv.includes("--allow-local-http");

  if (argv.includes("--status")) {
    const safeOrigin = normalizeOrigin(origin, { allowLocalHttp });
    requireToken(token);
    const status = await readJson(
      await fetch(`${safeOrigin}/api/status`, {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
        redirect: "error",
      }),
      "the service status",
    );
    printStatus(status);
    return;
  }

  if (argv.includes("--sync")) {
    const supabaseUrl =
      argument(argv, "--supabase-url") ?? process.env.SUPABASE_URL ?? "";
    const keyFile = argument(argv, "--service-key-file");
    const serviceKey = keyFile
      ? (await readFile(keyFile, "utf8")).trim()
      : (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
    if (!supabaseUrl || !serviceKey) {
      throw new Error(
        "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or pass --supabase-url and " +
          "--service-key-file <path>. Keep the service role key out of shell history and out of git.",
      );
    }
    const mirror = createSupabaseMirror({
      url: supabaseUrl,
      serviceKey,
      bucket: argument(argv, "--bucket") ?? process.env.SUPABASE_BUCKET ?? undefined,
      quotaBytes:
        Number(
          argument(argv, "--quota-bytes") ??
            process.env.SUPABASE_MIRROR_QUOTA_BYTES,
        ) || undefined,
    });
    const result = await syncMirror({
      origin,
      token,
      mirror,
      log: (line) => console.log(line),
    });
    console.log(
      `Mirrored ${result.records} submission(s), ${result.files} attachment row(s), ` +
        `${megabytes(result.bytes)} uploaded.`,
    );
    if (result.skipped.length > 0) {
      console.log(
        `${result.skipped.length} object(s) did not fit under the ${megabytes(mirror.quotaBytes)} ` +
          "mirror quota; the originals are safe in R2. Free space, then run --sync again.",
      );
    }
    return;
  }

  const result = await exportSubmissions({
    origin,
    token,
    outDir,
    extract: argv.includes("--extract"),
    bundle: argv.includes("--bundle"),
    log: (line) => console.log(line),
  });
  console.log(
    `Exported ${result.count} submission(s) from ${origin} into ${result.outDir}`,
  );
  if (argv.includes("--extract")) {
    const failed = result.submissions.flatMap((submission) =>
      submission.attachments.filter((file) => file.extractionError),
    );
    console.log(
      failed.length === 0
        ? "Every archive was extracted."
        : `${failed.length} archive(s) could not be extracted; the originals are intact.`,
    );
  }
  if (argv.includes("--bundle")) {
    console.log(
      `Share bundles: ${join(result.outDir, "share")} (one zip per submission).`,
    );
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
