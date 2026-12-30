import { describe, expect, it } from "vitest";
import { parseMysqlPoolOptions } from "./db";

describe("parseMysqlPoolOptions", () => {
  it("enforces verified TLS in production even without query params", () => {
    const opts = parseMysqlPoolOptions("mysql://user:pass@db.example:3306/ovanite", true);
    expect(opts.ssl).toEqual({ rejectUnauthorized: true });
    expect(opts.host).toBe("db.example");
    expect(opts.database).toBe("ovanite");
    expect(opts.timezone).toBe("Z");
  });

  it("translates strict TLS query parameters to explicit mysql2 ssl config", () => {
    for (const param of [
      "ssl-mode=REQUIRED",
      "sslmode=require",
      "sslaccept=strict",
      "ssl=true",
      'ssl={"rejectUnauthorized":true}',
    ]) {
      const opts = parseMysqlPoolOptions(`mysql://u:p@db.example/ovanite?${param}`, true);
      expect(opts.ssl, param).toEqual({ rejectUnauthorized: true });
    }
  });

  it("rejects disabled, unverified, or duplicate TLS parameters in production", () => {
    for (const param of [
      "ssl-mode=DISABLED",
      "sslmode=verify_ca",
      "ssl=false",
      'ssl={"rejectUnauthorized":false}',
      "ssl=true&sslmode=disable",
      "ssl-mode=unknown",
    ]) {
      expect(() => parseMysqlPoolOptions(`mysql://u:p@db.example/ovanite?${param}`, true), param).toThrow();
    }
  });
});
