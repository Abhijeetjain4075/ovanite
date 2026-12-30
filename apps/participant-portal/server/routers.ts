import { COOKIE_NAME } from "@shared/const";
import * as db from "./db";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { resolvePortalRole } from "./portal/access";
import { portalRouter } from "./portal/router";

export const appRouter = router({
    // if you need to use socket.io, read and register route in server/_core/index.ts, all api should start with '/api/' so that the gateway can route correctly
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user ? {
      id: ctx.user.id,
      openId: ctx.user.openId,
      name: ctx.user.name,
      email: ctx.user.email,
      loginMethod: ctx.user.loginMethod,
      role: ctx.user.role,
      portalRole: resolvePortalRole(ctx.user),
      createdAt: ctx.user.createdAt,
      updatedAt: ctx.user.updatedAt,
      lastSignedIn: ctx.user.lastSignedIn,
    } : null),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      if (ctx.user && !ctx.user.isCron && ctx.user.id > 0) {
        try {
          await db.incrementUserSessionVersion(ctx.user.id);
        } catch {
          console.warn("[Auth] Failed to increment sessionVersion on logout");
        }
      }
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true,
      } as const;
    }),
  }),
  portal: portalRouter,
});

export type AppRouter = typeof appRouter;
