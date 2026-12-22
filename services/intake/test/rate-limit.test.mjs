import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import {
  recordRateFailure,
  releaseRateSlot,
  reserveRateSlot,
} from "../src/rate-limit.js";
import { SCHEMA_STATEMENTS } from "../src/schema.js";
import { createD1Store } from "../src/store-d1.js";

function createDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement);
  function build(sql, params = []) {
    return {
      bind(...args) {
        return build(sql, args);
      },
      async first() {
        const row = sqlite.prepare(sql).get(...params);
        return row ? { ...row } : null;
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    prepare(sql) {
      return build(sql);
    },
    raw: sqlite,
  };
}

describe("atomic rate-limit claims", () => {
  it("never lets concurrent claims pass the window maximum", async () => {
    const db = createDatabase();
    const store = createD1Store(db);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => store.claimRateToken("bucket:a", 1000, 3)),
    );
    assert.equal(results.filter((result) => result.allowed).length, 3);
    const blocked = await store.claimRateToken("bucket:a", 1000, 3);
    assert.equal(blocked.allowed, false);
    const row = db.raw
      .prepare("SELECT count FROM intake_rate WHERE bucket = ?")
      .get("bucket:a");
    assert.equal(Number(row.count), 3);
  });

  it("releases reserved slots for successful checks and floors at zero", async () => {
    const db = createDatabase();
    const store = createD1Store(db);
    const reservations = [];
    for (let index = 0; index < 3; index += 1) {
      const reservation = await reserveRateSlot(store, "bucket:b", 1000, 2);
      assert.equal(reservation.allowed, index < 2);
      reservations.push(reservation);
    }
    // Two slots were reserved; releasing both leaves the window empty again.
    await releaseRateSlot(store, "bucket:b", reservations[0]);
    await releaseRateSlot(store, "bucket:b", reservations[1]);
    const next = await reserveRateSlot(store, "bucket:b", 1000, 2);
    assert.equal(next.allowed, true);
    await releaseRateSlot(store, "bucket:b", next);
    await releaseRateSlot(store, "bucket:b", { reserved: true });
    const row = db.raw
      .prepare("SELECT count FROM intake_rate WHERE bucket = ?")
      .get("bucket:b");
    assert.equal(Number(row.count), 0);
  });

  it("keeps the legacy read-then-increment contract for stores without claims", async () => {
    const counts = new Map();
    const legacy = {
      async readRateToken(bucket) {
        return counts.get(bucket) ?? 0;
      },
      async takeRateToken(bucket) {
        const next = (counts.get(bucket) ?? 0) + 1;
        counts.set(bucket, next);
        return next;
      },
    };
    const first = await reserveRateSlot(legacy, "bucket:c", 1000, 2);
    assert.deepEqual(first, { allowed: true, reserved: false });
    await recordRateFailure(legacy, "bucket:c", 1000, first);
    await recordRateFailure(
      legacy,
      "bucket:c",
      1000,
      await reserveRateSlot(legacy, "bucket:c", 1000, 2),
    );
    const blocked = await reserveRateSlot(legacy, "bucket:c", 1000, 2);
    assert.equal(blocked.allowed, false);
  });
});
