import { z } from "zod";
import { notifyOwner } from "./notification";
import { ownerProcedure, publicProcedure, router } from "./trpc";

export const systemRouter = router({
  health: publicProcedure
    .input(
      z.object({
        timestamp: z.number().finite().min(0, "timestamp cannot be negative").max(Number.MAX_SAFE_INTEGER),
      })
    )
    .query(() => ({
      ok: true,
    })),

  // Notification is an owner action. Legacy DB admin flags never authorize it.
  notifyOwner: ownerProcedure
    .input(
      z.object({
        title: z.string().trim().min(1, "title is required").max(1200),
        content: z.string().trim().min(1, "content is required").max(20000),
      })
    )
    .mutation(async ({ input }) => {
      const delivered = await notifyOwner(input);
      return {
        success: delivered,
      } as const;
    }),
});
