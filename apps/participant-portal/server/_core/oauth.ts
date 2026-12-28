import { createHash, timingSafeEqual } from "node:crypto";
import { COOKIE_NAME, SESSION_LIFETIME_MS, OAUTH_STATE_COOKIE, decodeOAuthState } from "@shared/const";
import { describeOperationalFailure } from "./redact";
import { parse as parseCookieHeader } from "cookie";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import { sdk } from "./sdk";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

function digestEqual(expected: string, actual: string): boolean {
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const actualDigest = createHash("sha256").update(actual, "utf8").digest();
  return timingSafeEqual(expectedDigest, actualDigest);
}

function isAllowedRedirectUri(redirectUri: string, req: Request): boolean {
  if (!redirectUri) return false;
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    return false;
  }
  if (
    parsed.pathname !== "/api/oauth/callback" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return false;
  }

  const configuredBase = ENV.assessmentPortalBaseUrl.trim();
  if (configuredBase) {
    try {
      const expected = new URL(configuredBase);
      return parsed.protocol === "https:" && parsed.origin === expected.origin;
    } catch {
      return false;
    }
  }
  if (ENV.isProduction) return false;

  const host = req.get("host");
  if (!host || parsed.host.toLowerCase() !== host.toLowerCase()) return false;
  return parsed.protocol === "https:" || parsed.protocol === "http:";
}

export function registerOAuthRoutes(app: Express) {
  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");

    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }

    // CSRF guard: the nonce in `state` must match the one-time cookie that
    // startLogin set in the browser that began this login. An attacker can
    // forge `state`, but cannot plant this cookie in the victim's browser.
    const { nonce, redirectUri } = decodeOAuthState(state);
    const expectedNonce = parseCookieHeader(req.headers.cookie ?? "")[OAUTH_STATE_COOKIE];
    if (
      typeof nonce !== "string" ||
      !nonce ||
      typeof expectedNonce !== "string" ||
      !expectedNonce ||
      !digestEqual(expectedNonce, nonce)
    ) {
      res.status(403).json({ error: "invalid oauth state" });
      return;
    }
    const cookieOptions = getSessionCookieOptions(req);
    res.clearCookie(OAUTH_STATE_COOKIE, {
      path: "/",
      secure: cookieOptions.secure,
      sameSite: cookieOptions.sameSite,
      httpOnly: true,
    });
    if (!isAllowedRedirectUri(redirectUri, req)) {
      res.status(400).json({ error: "invalid oauth redirect URI" });
      return;
    }

    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);

      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }
      if (userInfo.openId.startsWith("cron:")) {
        res.status(403).json({ error: "Forbidden identity" });
        return;
      }
      if (typeof (userInfo as { projectId?: unknown }).projectId === "string" &&
          (userInfo as { projectId?: string }).projectId !== ENV.appId) {
        res.status(403).json({ error: "OAuth project mismatch" });
        return;
      }
      const loginMethod = userInfo.loginMethod ?? userInfo.platform ?? null;
      if (
        userInfo.openId.length > 64 ||
        (userInfo.name && userInfo.name.length > 255) ||
        (userInfo.email && userInfo.email.length > 320) ||
        (loginMethod && loginMethod.length > 64)
      ) {
        res.status(400).json({ error: "User profile field exceeds allowed length" });
        return;
      }

      await db.upsertUser({
        openId: userInfo.openId,
        name: userInfo.name || null,
        email: userInfo.email ?? null,
        loginMethod,
        lastSignedIn: new Date(),
      });

      const sessionToken = await sdk.createSessionToken(userInfo.openId, {
        name: userInfo.name || "",
        expiresInMs: SESSION_LIFETIME_MS,
      });

      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: SESSION_LIFETIME_MS });

      res.redirect(302, "/");
    } catch (error) {
      console.error(describeOperationalFailure("oauth_callback", error));
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}
