import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import mysql, { type Pool } from "mysql2";
import { InsertUser, users } from "../drizzle/schema";
import { ENV } from './_core/env';
import { describeDatabaseOperation } from './_core/redact';

let _pool: Pool | null = null;
let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Pin both driver decoding (`timezone: "Z"`) and MySQL session time zone
      // (`+00:00`) so TIMESTAMP values used in audit hash chain v2 never shift
      // across host timezone or DST changes.
      const pool = mysql.createPool({
        uri: process.env.DATABASE_URL,
        timezone: "Z",
        connectionLimit: 10,
        maxIdle: 10,
        idleTimeout: 60_000,
        connectTimeout: 10_000,
        enableKeepAlive: true,
        waitForConnections: true,
        queueLimit: 50,
      });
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

  const db = await getDb();
  if (!db) {
    throw new Error("Database is not available");
  }

  try {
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
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

// TODO: add feature queries here as your schema grows.
