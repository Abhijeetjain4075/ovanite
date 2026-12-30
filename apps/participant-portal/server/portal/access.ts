import type { User } from "../../drizzle/schema";
import { ENV } from "../_core/env";

export type PortalRole = "participant" | "owner" | "editor" | "viewer";
export type StaffRole = Exclude<PortalRole, "participant">;

export const CRON_OPEN_ID_PREFIX = "cron_";

/**
 * Portal authority has one source: the verified provider identity explicitly
 * configured as OWNER_OPEN_ID. Legacy project-admin flags never promote a
 * participant or create staff membership. Stale persisted owner values and
 * cron_ scheduled-task identities fail closed to participant.
 */
export function resolvePortalRole(user: Pick<User, "openId" | "portalRole" | "role">): PortalRole {
  const openId = typeof user.openId === "string" ? user.openId : "";
  if (!openId || openId !== openId.trim() || openId.startsWith(CRON_OPEN_ID_PREFIX)) {
    return "participant";
  }
  const ownerOpenId = ENV.ownerOpenId.trim();
  if (ownerOpenId && !ownerOpenId.startsWith(CRON_OPEN_ID_PREFIX) && openId === ownerOpenId) {
    return "owner";
  }
  if (user.portalRole === "editor" || user.portalRole === "viewer") return user.portalRole;
  return "participant";
}

export function isStaffRole(role: PortalRole): role is StaffRole {
  return role === "owner" || role === "editor" || role === "viewer";
}

export function canReview(role: PortalRole): boolean {
  return role === "owner" || role === "editor";
}
