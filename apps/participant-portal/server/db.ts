import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import mysql, { type Pool, type PoolOptions } from "mysql2";
import { InsertUser, users } from "../drizzle/schema";
import { ENV } from './_core/env';
import { describeDatabaseOperation } from './_core/redact';

let _pool: Pool | null = null;
let _db: ReturnType<typeof drizzle> | null = null;

const TLS_PARAM_NAMES = new Set(["ssl", "ssl-mode", "sslmode", "sslaccept"]);
const STRICT_TLS_VALUES = new Set(["require", "required", "verify-full", "verify_full", "verify_identity", "strict", "true", "1"]);
const DISABLED_TLS_VALUES = new Set(["disabled", "disable", "false", "0", "preferred", "prefer", "allow", "verify_ca"]);

/**
 * Translate DATABASE_URL into explicit mysql2 pool options.
 * mysql2 ignores `?ssl-mode=REQUIRED` / `?sslmode=require` / `?sslaccept=strict`
 * and throws on `?ssl=true`, so TLS must be configured explicitly via `ssl`.
 */
export function parseMysqlPoolOptions(
  databaseUrl: string,
  requireTls: boolean = process.env.NODE_ENV === "production",
): PoolOptions {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mysql2:") {
    throw new Error("DATABASE_URL must use mysql:// protocol.");
  }
  const host = parsed.hostname;
  const database = parsed.pathname.replace(/^\/+/, "");
  if (!host || !database) {
    throw new Error("DATABASE_URL must include a host and database name.");
  }

  let explicitSsl: PoolOptions["ssl"] | undefined;
  let seenTlsParam = false;
  for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
    const key = rawKey.toLowerCase();
    if (!TLS_PARAM_NAMES.has(key)) continue;
    if (seenTlsParam) {
      throw new Error("DATABASE_URL contains duplicate or conflicting TLS parameters.");
    }
    seenTlsParam = true;
    const value = rawValue.trim();
    const lower = value.toLowerCase();
    if (key === "ssl" && value.startsWith("{")) {
      let jsonSsl: unknown;
      try {
        jsonSsl = JSON.parse(value);
      } catch {
        throw new Error("DATABASE_URL ssl JSON parameter is invalid.");
      }
      if (typeof jsonSsl !== "object" || jsonSsl === null || Array.isArray(jsonSsl)) {
        throw new Error("DATABASE_URL ssl JSON parameter must be an object.");
      }
      const record = jsonSsl as Record<string, unknown>;
      if (record.rejectUnauthorized !== true) {
        throw new Error("DATABASE_URL ssl JSON must set rejectUnauthorized: true.");
      }
      explicitSsl = { ...(record as object), rejectUnauthorized: true };
    } else if (STRICT_TLS_VALUES.has(lower)) {
      explicitSsl = { rejectUnauthorized: true };
    } else if (DISABLED_TLS_VALUES.has(lower)) {
      if (requireTls) {
        throw new Error("DATABASE_URL must enforce verified TLS in production.");
      }
      explicitSsl = undefined;
    } else {
      throw new Error(`Unsupported DATABASE_URL TLS parameter: ${key}`);
    }
  }

  if (requireTls && !explicitSsl) {
    explicitSsl = { rejectUnauthorized: true };
  }

  const options: PoolOptions = {
    host,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(database),
    ...(explicitSsl ? { ssl: explicitSsl } : {}),
    timezone: "Z",
    connectionLimit: 10,
    maxIdle: 10,
    idleTimeout: 60_000,
    connectTimeout: 10_000,
    enableKeepAlive: true,
    waitForConnections: true,
    queueLimit: 50,
  };
  return options;
}

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Pin both driver decoding (`timezone: "Z"`) and MySQL session time zone
      // (`+00:00`) so TIMESTAMP values used in audit hash chain v2 never shift
      // across host timezone or DST changes.
      const pool = mysql.createPool(parseMysqlPoolOptions(process.env.DATABASE_URL));
      pool.on("connection", connection => {
        connection.query("SET time_zone = '+00:00'", error => {
          if (error) {
            console.warn(describeDatabaseOperation("set_time_zone", error));
            connection.destroy();
          }
        });
      });
      _pool = pool;
      _db = drizzle({ client: pool });
    } catch (error) {
      // Log only a stable shape: driver messages can embed SQL, hosts and
      // credentials. See _core/redact.ts.
      console.warn(describeDatabaseOperation("connect", error));
      _pool = null;
      _db = null;
    }
  }
  return _db;
}

export async function closeDb(): Promise<void> {
  const pool = _pool;
  _pool = null;
  _db = null;
  if (!pool) return;
  await new Promise<void>((resolve, reject) => {
    pool.end(error => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }
  if (user.openId !== user.openId.trim()) {
    throw new Error("User openId must not have leading or trailing whitespace");
  }

  const db = await getDb();
  if (!db) {
    throw new Error("Database is not available");
  }

  try {
    const existing = await db.select({ id: users.id, openId: users.openId })
      .from(users)
      .where(eq(users.openId, user.openId))
      .limit(1);
    if (existing.length > 0 && existing[0].openId !== user.openId) {
      throw new Error("User openId collation collision detected");
    }

    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (ENV.ownerOpenId && user.openId === ENV.ownerOpenId) {
      // Owner authority is resolved only from the configured identity; do not
      // grant a second, legacy administrator privilege bit.
      values.role = "user";
      updateSet.role = "user";
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error(describeDatabaseOperation("upsertUser", error));
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  if (!openId || openId !== openId.trim()) return undefined;
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  if (result.length === 0 || result[0].openId !== openId) return undefined;
  return result[0];
}

export async function incrementUserSessionVersion(userId: number): Promise<boolean> {
  if (!Number.isSafeInteger(userId) || userId <= 0) return false;
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot increment sessionVersion: database not available");
    return false;
  }
  await db
    .update(users)
    .set({ sessionVersion: sql`${users.sessionVersion} + 1` })
    .where(eq(users.id, userId));
  return true;
}
