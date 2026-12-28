#!/usr/bin/env node
/**
 * Backend migration invariant gate.
 *
 * `main` deliberately consolidated the product-image and authorization work
 * into a single pending migration, `20261029_150000.mo`, and the Motoko
 * stable-state check runs with `check-limit = 1`. A branch that still carries
 * `20261029_100000.mo` therefore cannot be merged without turning the gate red.
 *
 * Run this in CI so that invariant is enforced by tooling instead of review
 * memory. It reads filenames only; it does not modify the tree.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const MIGRATIONS_DIR = "src/backend/migrations";
const FORBIDDEN = ["20261029_100000.mo"];
const BASELINE_PREFIX = "20260918_140000";
const MAX_PENDING = 1;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = path.join(root, MIGRATIONS_DIR);

const MIGRATION_FILENAME_PATTERN = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.mo$/;

function isValidMigrationTimestamp(name) {
  const match = MIGRATION_FILENAME_PATTERN.exec(name);
  if (!match) return false;
  const [, y, m, d, hh, mm, ss] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

async function listMotokoFiles(dir, prefix = "") {
  const results = [];
  const dirents = await readdir(dir, { withFileTypes: true });
  for (const dirent of dirents) {
    const rel = prefix ? `${prefix}/${dirent.name}` : dirent.name;
    if (dirent.isDirectory()) {
      results.push(...await listMotokoFiles(path.join(dir, dirent.name), rel));
    } else if (dirent.name.endsWith(".mo")) {
      results.push(rel);
    }
  }
  return results;
}

const entries = (await listMotokoFiles(directory))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const failures = [];

for (const name of entries) {
  if (name.includes("/") || !isValidMigrationTimestamp(name)) {
    failures.push(
      `Invalid migration filename ${name}; expected top-level strict valid calendar YYYYMMDD_HHMMSS.mo.`,
    );
  }
}

for (const forbidden of FORBIDDEN) {
  if (entries.includes(forbidden)) {
    failures.push(
      `Forbidden migration ${forbidden} is present. It was consolidated into 20261029_150000.mo; reintroducing it exceeds check-limit=1.`,
    );
  }
}

const pending = entries.filter(
  name => !name.includes("/") && isValidMigrationTimestamp(name) && name.slice(0, 15) > BASELINE_PREFIX,
);
if (pending.length !== MAX_PENDING) {
  failures.push(
    `Expected exactly ${MAX_PENDING} pending migration after ${BASELINE_PREFIX}, found ${pending.length}: ${pending.join(", ") || "(none)"}.`,
  );
}

try {
  const mopsToml = await readFile(path.join(root, "mops.toml"), "utf8");
  const section = mopsToml.match(/\[canisters\.backend\.migrations\]([\s\S]*?)(?:\n\[|$)/);
  const limitMatch = section?.[1].match(/^\s*check-limit\s*=\s*(\d+)\s*$/m);
  if (!limitMatch || Number(limitMatch[1]) !== MAX_PENDING) {
    failures.push(`Expected [canisters.backend.migrations] check-limit = ${MAX_PENDING} in mops.toml.`);
  }
} catch {
  failures.push("Unable to read mops.toml to verify check-limit.");
}

if (entries.length === 0) {
  failures.push(`No migrations found in ${MIGRATIONS_DIR}.`);
}

if (failures.length > 0) {
  console.error("Backend migration invariant check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`Migration invariants OK (${entries.length} migrations, ${pending.length} pending: ${pending[0]}).`);
