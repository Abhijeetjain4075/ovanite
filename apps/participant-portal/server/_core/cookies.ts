import type { CookieOptions, Request } from "express";

export function getSessionCookieOptions(_req: Request): CookieOptions {
  // Default to Lax for CSRF defense; allow cross-site preview frames only when opted in.
  const sameSite = process.env.OVANITE_ALLOW_IFRAME_COOKIES === "true" ? "none" : "lax";
  return { httpOnly: true, path: "/", sameSite, secure: true };
}
