import { createHash, timingSafeEqual } from "node:crypto";
import { COOKIE_NAME, SESSION_LIFETIME_MS, OAUTH_STATE_COOKIE, decodeOAuthState } from "@shared/const";
import { describeOperationalFailure } from "./redact";
import { parse as parseCookieHeader } from "cookie";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import { CRON_OPEN_ID_PREFIX } from "../portal/access";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import { sdk } from "./sdk";

const UNSAFE_PROFILE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

      if (
        typeof userInfo.openId !== "string" ||
        !userInfo.openId ||
        userInfo.openId !== userInfo.openId.trim() ||
        UNSAFE_PROFILE_CHARS.test(userInfo.openId)
      ) {
        res.status(400).json({ error: "openId missing or invalid in user info" });
        return;
      }
      if (userInfo.openId.startsWith(CRON_OPEN_ID_PREFIX) || userInfo.openId.startsWith("cron:")) {
        res.status(403).json({ error: "Forbidden identity" });
        return;
      }
      const userProjectId = (userInfo as { projectId?: unknown }).projectId;
      if (ENV.appId && (typeof userProjectId !== "string" || userProjectId !== ENV.appId)) {
        res.status(403).json({ error: "OAuth project mismatch" });
        return;
      }
      const rawName = userInfo.name;
      const rawEmail = userInfo.email;
      const loginMethod = userInfo.loginMethod ?? userInfo.platform ?? null;
      if (
        userInfo.openId.length > 64 ||
        (rawName !== undefined && rawName !== null && (typeof rawName !== "string" || rawName.length > 255 || UNSAFE_PROFILE_CHARS.test(rawName))) ||
        (rawEmail !== undefined && rawEmail !== null && (typeof rawEmail !== "string" || rawEmail.length > 320 || UNSAFE_PROFILE_CHARS.test(rawEmail) || (rawEmail.length > 0 && !BASIC_EMAIL_PATTERN.test(rawEmail.trim())))) ||
        (loginMethod !== null && (typeof loginMethod !== "string" || loginMethod.length > 64 || UNSAFE_PROFILE_CHARS.test(loginMethod)))
      ) {
        res.status(400).json({ error: "User profile field is invalid" });
        return;
      }

      await db.upsertUser({
        openId: userInfo.openId,
        name: rawName || null,
        email: rawEmail ? rawEmail.trim() : null,
        loginMethod,
        lastSignedIn: new Date(),
      });

      const user = await db.getUserByOpenId(userInfo.openId);
      if (!user) {
        throw new Error("User record unavailable after sign-in");
      }

      const sessionToken = await sdk.createSessionToken(userInfo.openId, {
        name: userInfo.name || "",
        expiresInMs: SESSION_LIFETIME_MS,
        sessionVersion: user.sessionVersion,
      });

      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: SESSION_LIFETIME_MS });

      res.redirect(302, "/");
    } catch (error) {
      console.error(describeOperationalFailure("oauth_callback", error));
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}
