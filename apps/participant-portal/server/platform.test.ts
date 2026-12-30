import { afterEach, describe, expect, it, vi } from "vitest";
import { publicPlatformConfig, publicPlatformScript } from "./_core/publicConfig";
import { getSessionCookieOptions } from "./_core/cookies";
import { sdk } from "./_core/sdk";
import * as db from "./db";
import { COOKIE_NAME } from "../shared/const";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("current platform integration", () => {
  it("exposes only named public runtime configuration", () => {
    const env = { MANUS_PROJECT_ID: "project-test", MANUS_API_KEY: "server-only-test", MANUS_JWT_SECRET: "signing-only-test", DATABASE_URL: "db-only-test", MANUS_API_BROWSER_KEY: "public-browser-test", MANUS_ANALYTICS_ENDPOINT: "https://analytics.example", MANUS_ANALYTICS_WEBSITE_ID: "site-test" };
    expect(publicPlatformConfig(env)).toMatchObject({ projectId: "project-test", apiBrowserKey: "public-browser-test" });
    const script = publicPlatformScript(env);
    for (const value of [env.MANUS_API_KEY, env.MANUS_JWT_SECRET, env.DATABASE_URL]) expect(script).not.toContain(value);
    const appended: unknown[] = [];
    const fakeDocument = { createElement: () => ({ setAttribute() {} }), head: { appendChild: (node: unknown) => appended.push(node) } };
    new Function("window", "document", script)({}, fakeDocument);
    expect(appended).toHaveLength(0);
    new Function("window", "document", publicPlatformScript({}))({}, fakeDocument);
    expect(appended).toHaveLength(0);
  });
  it("uses a distinct secure app cookie behind the HTTPS Preview proxy", () => {
    expect(COOKIE_NAME).not.toBe("app_session_id");
    expect(getSessionCookieOptions({ protocol: "http", headers: {} } as never)).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });
  });
  it("binds signed app sessions to this project and accepts an empty display name", async () => {
    vi.stubEnv("MANUS_PROJECT_ID", "project-test");
    vi.stubEnv("MANUS_JWT_SECRET", "unit-test-signing-key-never-deployed");
    const token = await sdk.signSession({ openId: "user-test", appId: "project-test", name: "", sv: 2 });
    expect(await sdk.verifySession(token)).toMatchObject({ openId: "user-test", sv: 2 });
    vi.stubEnv("MANUS_PROJECT_ID", "different-project");
    expect(await sdk.verifySession(token)).toBeNull();
  });
  it("rejects revoked sessions when token sv differs from persisted sessionVersion", async () => {
    vi.stubEnv("MANUS_PROJECT_ID", "project-test");
    vi.stubEnv("MANUS_JWT_SECRET", "unit-test-signing-key-never-deployed");
    const token = await sdk.signSession({ openId: "user-test", appId: "project-test", name: "Test", sv: 1 });
    vi.spyOn(db, "getUserByOpenId").mockResolvedValue({
      id: 42,
      openId: "user-test",
      name: "Test",
      email: "test@example.com",
      loginMethod: "manus",
      role: "user",
      portalRole: "participant",
      sessionVersion: 2,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    });
    await expect(
      sdk.authenticateRequest({ headers: { cookie: `${COOKIE_NAME}=${token}` } } as never),
    ).rejects.toThrow(/Session revoked/);
    await expect(
      sdk.signSession({ openId: "user-test", appId: "project-test", name: "Test", sv: 0 }),
    ).rejects.toThrow(/positive integer/);
  });
  it("fails closed when OAuth user info omits projectId during cron or sync auth", async () => {
    vi.stubEnv("MANUS_PROJECT_ID", "project-test");
    vi.stubEnv("MANUS_JWT_SECRET", "unit-test-signing-key-never-deployed");
    const cronToken = await sdk.signSession({ openId: "cron_job_1", appId: "project-test", name: "Cron" });
    vi.spyOn(sdk, "getUserInfoWithJwt").mockResolvedValue({
      openId: "cron_job_1",
      name: "Cron",
      taskUid: "task-1",
    } as never);
    await expect(
      sdk.authenticateRequest({ headers: { cookie: `${COOKIE_NAME}=${cronToken}` } } as never),
    ).rejects.toThrow(/project mismatch/i);

    const userToken = await sdk.signSession({ openId: "new-user", appId: "project-test", name: "New", sv: 1 });
    vi.spyOn(db, "getUserByOpenId").mockResolvedValue(undefined);
    vi.spyOn(sdk, "getUserInfoWithJwt").mockResolvedValue({
      openId: "new-user",
      name: "New",
    } as never);
    await expect(
      sdk.authenticateRequest({ headers: { cookie: `${COOKIE_NAME}=${userToken}` } } as never),
    ).rejects.toThrow(/Failed to sync user info/i);
  });
});
