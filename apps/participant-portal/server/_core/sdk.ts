import { AXIOS_TIMEOUT_MS, COOKIE_NAME, SESSION_LIFETIME_MS, decodeOAuthState } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { CRON_OPEN_ID_PREFIX } from "../portal/access";
import { ENV } from "./env";
import { describeOperationalFailure } from "./redact";
import type {
  ExchangeTokenRequest,
  ExchangeTokenResponse,
  GetUserInfoResponse,
  GetUserInfoWithJwtRequest,
  GetUserInfoWithJwtResponse,
} from "./types/manusTypes";
// Utility function
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
  sv?: number;
};

const EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
const GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
const GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;
const SESSION_CLOCK_SKEW_SECONDS = 5;
const MAX_OAUTH_JSON_BYTES = 128 * 1024;

export interface OAuthHttpClient {
  post<T>(path: string, payload: unknown, config: { baseURL: string }): Promise<{ data: T }>;
}

function resolveValidatedOAuthBaseUrl(rawBaseUrl: string): URL {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    throw new Error("MANUS_OAUTH_API_URL is not configured");
  }
  const parsed = new URL(trimmed);
  const allowedProtocol = parsed.protocol === "https:" || (!ENV.isProduction && parsed.protocol === "http:");
  if (!allowedProtocol || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("MANUS_OAUTH_API_URL must be a valid HTTPS origin URL without credentials");
  }
  return parsed;
}

async function readBoundedOAuthJson<T>(response: Response): Promise<T> {
  const declared = response.headers.get("content-length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_OAUTH_JSON_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("OAuth response exceeded size limit");
  }
  if (!response.body) {
    throw new Error("OAuth response body was empty");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_OAUTH_JSON_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("OAuth response exceeded size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(merged)) as T;
}

class OAuthService {
  constructor(private client: OAuthHttpClient) {
    console.log("[OAuth] Provider endpoint configured:", Boolean(ENV.oAuthServerUrl));
  }

  private resolveRequestConfig() {
    const baseURL = resolveValidatedOAuthBaseUrl(ENV.oAuthServerUrl).toString().replace(/\/+$/, "");
    return { baseURL };
  }

  private decodeState(state: string): string {
    return decodeOAuthState(state).redirectUri;
  }

  async getTokenByCode(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    const redirectUri = this.decodeState(state);
    if (!redirectUri) {
      throw new Error("Invalid OAuth redirectUri");
    }
    const payload: ExchangeTokenRequest = {
      clientId: ENV.appId,
      grantType: "authorization_code",
      code,
      redirectUri,
    };

    const { data } = await this.client.post<ExchangeTokenResponse>(
      EXCHANGE_TOKEN_PATH,
      payload,
      this.resolveRequestConfig()
    );

    return data;
  }

  async getUserInfoByToken(
    token: ExchangeTokenResponse
  ): Promise<GetUserInfoResponse> {
    const { data } = await this.client.post<GetUserInfoResponse>(
      GET_USER_INFO_PATH,
      {
        accessToken: token.accessToken,
      },
      this.resolveRequestConfig()
    );

    return data;
  }
}

const createOAuthHttpClient = (): OAuthHttpClient => ({
  async post<T>(path: string, payload: unknown, config: { baseURL: string }): Promise<{ data: T }> {
    const base = resolveValidatedOAuthBaseUrl(config.baseURL);
    const target = new URL(path.replace(/^\/+/, ""), base.toString().replace(/\/+$/, "") + "/");
    if (target.origin !== base.origin) {
      throw new Error("OAuth request path escaped configured origin");
    }
    const response = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(AXIOS_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`OAuth upstream request failed (${response.status})`);
    }
    const data = await readBoundedOAuthJson<T>(response);
    return { data };
  },
});

class SDKServer {
  private readonly client: OAuthHttpClient;
  private readonly oauthService: OAuthService;

  constructor(client: OAuthHttpClient = createOAuthHttpClient()) {
    this.client = client;
    this.oauthService = new OAuthService(this.client);
  }

  private deriveLoginMethod(
    platforms: unknown,
    fallback: string | null | undefined
  ): string | null {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set<string>(
      platforms.filter((p): p is string => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (
      set.has("REGISTERED_PLATFORM_MICROSOFT") ||
      set.has("REGISTERED_PLATFORM_AZURE")
    )
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }

  /**
   * Exchange OAuth authorization code for access token
   * @example
   * const tokenResponse = await sdk.exchangeCodeForToken(code, state);
   */
  async exchangeCodeForToken(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    return this.oauthService.getTokenByCode(code, state);
  }

  /**
   * Get user information using access token
   * @example
   * const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
   */
  async getUserInfo(accessToken: string): Promise<GetUserInfoResponse> {
    const data = await this.oauthService.getUserInfoByToken({
      accessToken,
    } as ExchangeTokenResponse);
    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoResponse;
  }

  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) {
      return new Map<string, string>();
    }

    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }

  private getSessionSecret() {
    const secret = ENV.cookieSecret.trim();
    if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
      throw new Error("MANUS_JWT_SECRET must be configured with at least 32 bytes");
    }
    return new TextEncoder().encode(secret);
  }

  /**
   * Create a session token for a Manus user openId
   * @example
   * const sessionToken = await sdk.createSessionToken(userInfo.openId);
   */
  async createSessionToken(
    openId: string,
    options: { expiresInMs?: number; name?: string; sessionVersion?: number } = {}
  ): Promise<string> {
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || "",
        sv: options.sessionVersion ?? 1,
      },
      options
    );
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number } = {}
  ): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? SESSION_LIFETIME_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret();
    const sv = payload.sv ?? 1;
    if (!Number.isSafeInteger(sv) || sv < 1) {
      throw new Error("Session version must be a positive integer");
    }

    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name,
      sv,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<{ openId: string; appId: string; name: string; sv?: number } | null> {
    if (!cookieValue) {
      return null;
    }

    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
        // A session is only meaningful with both timestamps present: an `exp`
        // makes it expire, and an `iat` lets a forged long-lived token be told
        // apart from one this server actually issued. `clockTolerance` absorbs
        // small skew instead of flapping sessions at the boundary.
        requiredClaims: ["exp", "iat"],
        clockTolerance: SESSION_CLOCK_SKEW_SECONDS,
      });
      const { openId, appId, name, iat, exp, sv } = payload as Record<string, unknown>;
      const nowSeconds = Math.floor(Date.now() / 1000);
      const maxLifetimeSeconds = SESSION_LIFETIME_MS / 1000 + SESSION_CLOCK_SKEW_SECONDS;
      const validSv =
        sv === undefined || (typeof sv === "number" && Number.isSafeInteger(sv) && sv >= 1);

      if (
        !isNonEmptyString(openId) ||
        (!isNonEmptyString(appId) || appId !== ENV.appId) ||
        typeof name !== "string" ||
        !validSv ||
        typeof iat !== "number" ||
        !Number.isFinite(iat) ||
        typeof exp !== "number" ||
        !Number.isFinite(exp) ||
        exp <= iat ||
        exp - iat > maxLifetimeSeconds ||
        iat > nowSeconds + SESSION_CLOCK_SKEW_SECONDS
      ) {
        console.warn("[Auth] Session payload missing required fields or invalid lifetime");
        return null;
      }

      return {
        openId,
        appId,
        name,
        ...(typeof sv === "number" ? { sv } : {}),
      };
    } catch (error) {
      console.warn(describeOperationalFailure("auth_session_verify", error));
      return null;
    }
  }

  async getUserInfoWithJwt(
    jwtToken: string
  ): Promise<GetUserInfoWithJwtResponse> {
    const baseURL = ENV.oAuthServerUrl.trim();
    if (!baseURL) {
      throw new Error("MANUS_OAUTH_API_URL is not configured");
    }
    const payload: GetUserInfoWithJwtRequest = {
      jwtToken,
      projectId: ENV.appId,
    };

    const { data } = await this.client.post<GetUserInfoWithJwtResponse>(
      GET_USER_INFO_WITH_JWT_PATH,
      payload,
      { baseURL }
    );

    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoWithJwtResponse;
  }

  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    // 1. Prefer the session cookie (regular OAuth login).
    const cookies = this.parseCookies(req.headers.cookie);
    let sessionToken = cookies.get(COOKIE_NAME);
    if (!sessionToken && req.path.startsWith("/api/scheduled/")) {
      const ticket = cookies.get("app_session_id");
      const identity = await this.verifySession(ticket);
      if (identity?.openId.startsWith(CRON_OPEN_ID_PREFIX)) sessionToken = ticket;
    }

    // 2. Optional fallback to the Authorization header (Preview auto-login via
    //    sessionStorage), used when the browser blocks iframe cookies such as
    //    Safari ITP, private browsing, or iOS/Android WebView. A JS-readable
    //    bearer token is strictly weaker than an HttpOnly cookie, so it is
    //    enabled only outside production or by explicit opt-in.
    if (!sessionToken && ENV.allowBearerSessionFallback) {
      const authHeader = req.headers.authorization;
      if (typeof authHeader === "string") {
        const match = authHeader.match(/^Bearer\s+(.+)$/i);
        if (match) sessionToken = match[1].trim();
      }
    }

    const session = await this.verifySession(sessionToken);

    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }

    if (session.openId.startsWith(CRON_OPEN_ID_PREFIX)) {
      const userInfo = await this.getUserInfoWithJwt(sessionToken ?? "");
      const projectId = (userInfo as { projectId?: unknown }).projectId;
      if (ENV.appId && (typeof projectId !== "string" || projectId !== ENV.appId)) {
        throw ForbiddenError("Cron session project mismatch");
      }
      if (userInfo.openId !== session.openId) {
        throw ForbiddenError("Cron session identity mismatch");
      }
      const taskUid = userInfo.taskUid ?? null;
      if (!taskUid) {
        throw ForbiddenError("Cron session missing task_uid");
      }
      return buildCronUser(userInfo);
    }

    const sessionUserId = session.openId;
    const signedInAt = new Date();
    let user = await db.getUserByOpenId(sessionUserId);

    // If user not in DB, sync from OAuth server automatically
    if (!user) {
      try {
        const userInfo = await this.getUserInfoWithJwt(sessionToken ?? "");
        const projectId = (userInfo as { projectId?: unknown }).projectId;
        if (ENV.appId && (typeof projectId !== "string" || projectId !== ENV.appId)) {
          throw ForbiddenError("OAuth project mismatch");
        }
        if (userInfo.openId !== sessionUserId) {
          throw ForbiddenError("OAuth identity mismatch");
        }
        await db.upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: signedInAt,
        });
        user = await db.getUserByOpenId(sessionUserId);
      } catch (error) {
        console.error(describeOperationalFailure("auth_oauth_sync", error));
        throw ForbiddenError("Failed to sync user info");
      }
    }

    if (!user) {
      throw ForbiddenError("User not found");
    }

    if (
      typeof session.sv !== "number" ||
      !Number.isSafeInteger(session.sv) ||
      session.sv !== user.sessionVersion
    ) {
      throw ForbiddenError("Session revoked");
    }

    // lastSignedIn is updated at OAuth sign-in, not on every API call.
    // Avoid turning every authenticated request into a database write.
    return user;
  }
}

/** Result of `sdk.authenticateRequest`. Cron callbacks set `isCron=true` and `taskUid`; see `the Webdev skill references/scheduled-work.md`. */
export type AuthenticatedUser = User & {
  taskUid?: string;
  isCron?: boolean;
};

function buildCronUser(
  userInfo: GetUserInfoWithJwtResponse
): AuthenticatedUser {
  const now = new Date();
  return {
    id: -1,
    openId: userInfo.openId,
    name: userInfo.name || "Manus Scheduled Task",
    email: null,
    loginMethod: null,
    role: "user",
    portalRole: "participant",
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
    taskUid: userInfo.taskUid ?? undefined,
    isCron: true,
  };
}

export const sdk = new SDKServer();
