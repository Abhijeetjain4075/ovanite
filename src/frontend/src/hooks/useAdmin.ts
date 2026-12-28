import { useBackendActor } from "@/hooks/useBackendActor";
import { useIdentity } from "@/hooks/useIdentity";
import type { Admin } from "@/types/content";
import { useQuery } from "@tanstack/react-query";

export const callerAdminQueryKey = ["admin", "caller"] as const;

/**
 * The caller's admin record, or `null` when the caller is not an admin.
 * Drives the admin nav entry point and admin route gating.
 */
export function useAdmin() {
  const { actor, isFetching } = useBackendActor();
  const { identity, isAuthenticated } = useIdentity();
  const principalText = identity?.getPrincipal().toText() ?? "anonymous";

  return useQuery<Admin | null>({
    queryKey: [...callerAdminQueryKey, principalText],
    queryFn: async () => {
      if (!actor) return null;
      return actor.getCallerAdmin();
    },
    enabled: !!actor && !isFetching && isAuthenticated,
  });
}

/** Whether the caller is the owner (highest privilege). */
export function useIsOwner() {
  const { actor, isFetching } = useBackendActor();
  const { identity, isAuthenticated } = useIdentity();
  const principalText = identity?.getPrincipal().toText() ?? "anonymous";

  return useQuery<boolean>({
    queryKey: ["admin", "is-owner", principalText],
    queryFn: async () => {
      if (!actor) return false;
      return actor.isCallerOwner();
    },
    enabled: !!actor && !isFetching && isAuthenticated,
  });
}
