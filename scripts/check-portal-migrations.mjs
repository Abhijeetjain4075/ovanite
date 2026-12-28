#!/usr/bin/env node
/**
 * Participant portal migration invariant gate.
 *
 * `drizzle-kit generate` cannot run in this repository (0.31.5 throws
 * `invalid_union` on `onUpdateNow()`), so migrations and snapshots are written
 * by hand. That makes drift a review-memory problem: a hand-edited snapshot can
 * silently claim a column that no migration adds.
 *
 * This gate enforces the structural invariants of the hand-maintained chain and
 * is read-only:
 *   - the journal parses, indices are contiguous and tags are unique;
 *   - every journal entry has a `.sql` file and no `.sql` file is orphaned;
 *   - every entry has a snapshot whose `prevId` links to its predecessor;
 *   - every table/column that first appears in snapshot N is named by the SQL
 *     of migration N.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PORTAL_DIR = "apps/participant-portal";
const DRIZZLE_DIR = "drizzle";
const META_DIR = "drizzle/meta";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const drizzleDir = path.join(root, PORTAL_DIR, DRIZZLE_DIR);
const metaDir = path.join(root, PORTAL_DIR, META_DIR);

const failures = [];
const fail = message => failures.push(message);

const TAG_PATTERN = /^\d{4}_[a-z0-9_]+$/;

function stripSqlComments(sql) {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inSingle) {
      out += ch;
      if (ch === "\\" && next !== undefined) { out += next; i += 1; }
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === "\\" && next !== undefined) { out += next; i += 1; }
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inBacktick) {
      out += ch;
      if (ch === "`") inBacktick = false;
      continue;
    }
    if (ch === "-" && next === "-" && (sql[i + 2] === " " || sql[i + 2] === "\t" || sql[i + 2] === "\n" || sql[i + 2] === "\r" || sql[i + 2] === ">" || sql[i + 2] === undefined)) {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      if (i < sql.length) out += "\n";
      continue;
    }
    if (ch === "#") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      if (i < sql.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        if (sql[i] === "\n") out += "\n";
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "`") inBacktick = true;
    out += ch;
  }
  return out;
}

function splitSqlStatements(sql) {
  const statements = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    current += ch;
    if (inSingle) {
      if (ch === "\\" && next !== undefined) { current += next; i += 1; }
      else if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === "\\" && next !== undefined) { current += next; i += 1; }
      else if (ch === '"') inDouble = false;
    } else if (inBacktick) {
      if (ch === "`") inBacktick = false;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "`") {
      inBacktick = true;
    } else if (ch === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
    }
  }
  const trailing = current.trim();
  if (trailing) statements.push(trailing);
  return statements;
}

function splitAlterClauses(body) {
  const clauses = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    const next = body[i + 1];
    if (inSingle) {
      current += ch;
      if (ch === "\\" && next !== undefined) { current += next; i += 1; }
      else if (ch === "'") inSingle = false;
    } else if (inDouble) {
      current += ch;
      if (ch === "\\" && next !== undefined) { current += next; i += 1; }
      else if (ch === '"') inDouble = false;
    } else if (inBacktick) {
      current += ch;
      if (ch === "`") inBacktick = false;
    } else if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "`") {
      inBacktick = true;
      current += ch;
    } else if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) clauses.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const trailing = current.trim();
  if (trailing) clauses.push(trailing);
  return clauses;
}

const ROOT_PREV_ID = "00000000-0000-0000-0000-000000000000";

async function readJson(filePath, label) {
  const raw = await readFile(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (error) {
    fail(`${label} is not valid JSON (${error instanceof Error ? error.message : "parse error"}).`);
    return null;
  }
}

const journal = await readJson(path.join(metaDir, "_journal.json"), "drizzle/meta/_journal.json");
const sqlFiles = (await readdir(drizzleDir)).filter(name => name.endsWith(".sql")).sort();

if (journal) {
  const entries = Array.isArray(journal.entries) ? journal.entries : [];
  if (entries.length === 0) fail("Migration journal has no entries.");
  if (journal.dialect !== "mysql") fail(`Migration journal dialect must be mysql, found ${String(journal.dialect)}.`);
  if (typeof journal.version !== "string" || !/^\d+$/.test(journal.version)) {
    fail(`Migration journal version must be a numeric string, found ${String(journal.version)}.`);
  }

  const tags = new Set();
  const snapshotIds = new Set();
  let previousId = null;
  let previousSnapshot = null;
  let previousWhen = null;

  for (const [index, entry] of entries.entries()) {
    const tag = typeof entry.tag === "string" ? entry.tag : "";
    if (!TAG_PATTERN.test(tag)) {
      fail(`Journal entry ${index} has invalid tag "${tag}" (expected /^\\d{4}_[a-z0-9_]+$/).`);
      continue;
    }
    const expectedPrefix = String(index).padStart(4, "0");
    if (!tag.startsWith(`${expectedPrefix}_`)) {
      fail(`Journal entry "${tag}" prefix does not match expected index ${expectedPrefix}.`);
    }
    if (entry.idx !== index) fail(`Journal entry "${tag}" has idx ${String(entry.idx)}, expected ${index}.`);
    if (tags.has(tag)) fail(`Journal tag "${tag}" appears more than once.`);
    tags.add(tag);

    if (typeof entry.when !== "number" || !Number.isSafeInteger(entry.when) || entry.when <= 0) {
      fail(`Journal entry "${tag}" has invalid timestamp "when": ${String(entry.when)}.`);
    } else if (previousWhen !== null && entry.when <= previousWhen) {
      fail(`Journal entry "${tag}" timestamp ${entry.when} is not strictly greater than previous ${previousWhen}.`);
    } else {
      previousWhen = entry.when;
    }

    const sqlPath = path.resolve(drizzleDir, `${tag}.sql`);
    if (path.dirname(sqlPath) !== drizzleDir) {
      fail(`Journal entry "${tag}" escapes ${DRIZZLE_DIR}.`);
      continue;
    }
    let rawSql = null;
    try {
      rawSql = await readFile(sqlPath, "utf8");
      if (rawSql.trim().length === 0) fail(`Migration "${tag}" is empty.`);
    } catch {
      fail(`Journal entry "${tag}" has no matching ${DRIZZLE_DIR}/${tag}.sql.`);
    }

    const snapshotName = `${tag.slice(0, 4)}_snapshot.json`;
    const snapshot = await readJson(path.join(metaDir, snapshotName), `drizzle/meta/${snapshotName}`);
    if (!snapshot) continue;

    if (typeof snapshot.id !== "string" || !snapshot.id.trim()) {
      fail(`Snapshot "${snapshotName}" is missing a valid id.`);
    } else if (snapshotIds.has(snapshot.id)) {
      fail(`Snapshot "${snapshotName}" reuses duplicate id "${snapshot.id}".`);
    } else {
      snapshotIds.add(snapshot.id);
    }

    if (index === 0 && snapshot.prevId !== ROOT_PREV_ID) {
      fail(`Snapshot "${snapshotName}" prevId ${String(snapshot.prevId)} must equal root sentinel ${ROOT_PREV_ID}.`);
    } else if (previousId !== null && snapshot.prevId !== previousId) {
      fail(
        `Snapshot "${snapshotName}" prevId ${String(snapshot.prevId)} does not link to the previous snapshot id ${String(previousId)}.`,
      );
    }

    const prevTables = previousSnapshot?.tables ?? {};
    previousId = snapshot.id;
    previousSnapshot = snapshot;

    if (!rawSql) continue;

    const cleanSql = stripSqlComments(rawSql);
    const statements = splitSqlStatements(cleanSql);

    for (const [prevTableName, prevTable] of Object.entries(prevTables)) {
      const escapedPrev = prevTableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!Object.hasOwn(snapshot.tables ?? {}, prevTableName)) {
        const droppedOrRenamed = statements.some(stmt =>
          new RegExp(`^(?:DROP|RENAME)\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?\`${escapedPrev}\``, "i").test(stmt),
        );
        if (!droppedOrRenamed) {
          fail(`Snapshot "${snapshotName}" removes table "${prevTableName}" that ${tag}.sql never drops or renames.`);
        }
        continue;
      }
      const alterRegex = new RegExp(`^ALTER\\s+TABLE\\s+\`${escapedPrev}\`\\s+([\\s\\S]+);?$`, "i");
      const alterClauses = [];
      for (const stmt of statements) {
        const match = alterRegex.exec(stmt);
        if (!match) continue;
        alterClauses.push(...splitAlterClauses(match[1].replace(/;$/, "")));
      }
      for (const prevCol of Object.keys(prevTable?.columns ?? {})) {
        if (Object.hasOwn(snapshot.tables[prevTableName]?.columns ?? {}, prevCol)) continue;
        const escapedCol = prevCol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const removedInAlter = alterClauses.some(clause =>
          new RegExp(`^(?:DROP|CHANGE|RENAME)(?:\\s+COLUMN)?\\s+\`${escapedCol}\`(?:\\s|$)`, "i").test(clause),
        );
        if (!removedInAlter) {
          fail(`Snapshot "${snapshotName}" removes ${prevTableName}.${prevCol} that ${tag}.sql never drops or renames.`);
        }
      }
    }

    for (const [tableName, table] of Object.entries(snapshot.tables ?? {})) {
      const existed = Object.hasOwn(prevTables, tableName);
      const escaped = tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const createRegex = new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?\`${escaped}\`\\s*\\(([\\s\\S]*)\\)`, "i");
      const createStmt = statements.find(stmt => createRegex.test(stmt));
      const createMatch = createStmt ? createRegex.exec(createStmt) : null;
      if (!existed && !createMatch) {
        fail(`Snapshot "${snapshotName}" declares table "${tableName}" that ${tag}.sql never creates.`);
      }

      const createColumns = new Set();
      if (createMatch) {
        for (const rawLine of createMatch[1].split(/\r?\n/)) {
          const def = rawLine.trim().match(/^`([A-Za-z0-9_]+)`\s+/);
          if (def) createColumns.add(def[1]);
        }
      }

      const alterRegex = new RegExp(`^ALTER\\s+TABLE\\s+\`${escaped}\`\\s+([\\s\\S]+);?$`, "i");
      const alterClauses = [];
      for (const stmt of statements) {
        const match = alterRegex.exec(stmt);
        if (!match) continue;
        alterClauses.push(...splitAlterClauses(match[1].replace(/;$/, "")));
      }

      for (const columnName of Object.keys(table?.columns ?? {})) {
        const existedBefore = existed && Object.hasOwn(prevTables[tableName]?.columns ?? {}, columnName);
        if (existedBefore) continue;
        const column = columnName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const addedInAlter = alterClauses.some(clause =>
          new RegExp(`^(?:ADD|MODIFY|CHANGE)(?:\\s+COLUMN)?\\s+\`${column}\`(?:\\s|$)`, "i").test(clause),
        );
        const insideCreate = createColumns.has(columnName);
        if (!addedInAlter && !insideCreate) {
          fail(`Snapshot "${snapshotName}" declares ${tableName}.${columnName} that ${tag}.sql never adds.`);
        }
      }
    }
  }

  const known = new Set(Array.from(tags, tag => `${tag}.sql`));
  for (const file of sqlFiles) {
    if (!known.has(file)) fail(`${DRIZZLE_DIR}/${file} is not referenced by the migration journal.`);
  }
}

if (failures.length > 0) {
  console.error("Portal migration invariant check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`Portal migration invariants OK (${sqlFiles.length} migrations, chain intact).`);

