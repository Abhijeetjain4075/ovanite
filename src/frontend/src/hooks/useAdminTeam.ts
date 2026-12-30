import { useBackendActor } from "@/hooks/useBackendActor";
import { useIdentity } from "@/hooks/useIdentity";
import type { Admin, AdminRole } from "@/types/content";
import type { Principal } from "@icp-sdk/core/principal";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const adminTeamQueryKey = ["admin", "team"] as const;
export const ownerClaimedQueryKey = ["admin", "owner-claimed"] as const;

/** Every admin. Admin only. */
export function useAdminTeam() {
  const { actor, isFetching } = useBackendActor();
  const { identity, isAuthenticated } = useIdentity();
  const principalText = identity?.getPrincipal().toText() ?? "anonymous";

  return useQuery<Admin[]>({
    queryKey: [...adminTeamQueryKey, principalText],
    queryFn: async () => {
      if (!actor) return [];
      return actor.listAdmins();
    },
    enabled: !!actor && !isFetching && isAuthenticated,
  });
}

/**
 * Whether owner setup is closed. `true` means an owner exists or bootstrap is
 * disabled because no owner principal is configured. `false` means the backend
 * has a configured owner principal and the one-time claim may be attempted.
 */
export function useIsOwnerClaimed() {
  const { actor, isFetching } = useBackendActor();
  const { identity, isAuthenticated } = useIdentity();
  const principalText = identity?.getPrincipal().toText() ?? "anonymous";

  return useQuery<boolean>({
    queryKey: [...ownerClaimedQueryKey, principalText],
    queryFn: async () => {
      if (!actor) return true;
      return actor.isOwnerClaimed();
    },
    enabled: !!actor && !isFetching && isAuthenticated,
  });
}

/**
 * Ownership claim. Succeeds only when no active configured owner exists, the
 * caller's principal matches the configured `ownerPrincipalText`, and `email`
 * matches the configured owner address; stale unconfigured owners are cleared.
 * The backend traps otherwise.
 */
export function useClaimOwner() {
  const { actor } = useBackendActor();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (email: string) => {
      if (!actor) throw new Error("Backend is not ready");
      return actor.claimOwner(email);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ownerClaimedQueryKey });
      void queryClient.invalidateQueries({ queryKey: adminTeamQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["admin", "caller"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "is-owner"] });
    },
  });
}

export function useAddAdmin() {
  const { actor } = useBackendActor();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      principal,
      role,
    }: {
      principal: Principal;
      role: AdminRole;
    }) => {
      if (!actor) throw new Error("Backend is not ready");
      return actor.addAdmin(principal, role);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminTeamQueryKey });
    },
  });
}

/** Changes a non-owner admin's role. Owner only. */
export function useSetAdminRole() {
  const { actor } = useBackendActor();
  const { identity } = useIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      principal,
      role,
    }: {
      principal: Principal;
      role: AdminRole;
    }) => {
      if (!actor) throw new Error("Backend is not ready");
      return actor.setAdminRole(principal, role);
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: adminTeamQueryKey });
      if (variables.principal.toText() === identity?.getPrincipal().toText()) {
        void queryClient.invalidateQueries({ queryKey: ["admin", "caller"] });
        void queryClient.invalidateQueries({ queryKey: ["admin", "is-owner"] });
      }
    },
  });
}

export function useRemoveAdmin() {
  const { actor } = useBackendActor();
  const { identity } = useIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (principal: Principal) => {
      if (!actor) throw new Error("Backend is not ready");
      return actor.removeAdmin(principal);
    },
    onSuccess: (_data, principal) => {
      void queryClient.invalidateQueries({ queryKey: adminTeamQueryKey });
      if (principal.toText() === identity?.getPrincipal().toText()) {
        void queryClient.invalidateQueries({ queryKey: ["admin", "caller"] });
        void queryClient.invalidateQueries({ queryKey: ["admin", "is-owner"] });
      }
    },
  });
}
