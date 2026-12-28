import type { Backend } from "@/backend";
import { siteContentQueryKey } from "@/hooks/useSiteContent";
import type { SiteContent } from "@/types/content";
import { useQuery } from "@tanstack/react-query";

export const backendHealthQueryKey = siteContentQueryKey;

/**
 * A canister actor object alone does not prove that the configured canister is
 * reachable. Public forms stay closed until a real read round-trip succeeds.
 * Shares the `["site-content"]` cache entry so it adds no duplicate query.
 */
export function useBackendHealth(
  actor: Backend | null | undefined,
  actorFetching: boolean,
) {
  const query = useQuery<SiteContent>({
    queryKey: siteContentQueryKey,
    queryFn: async () => {
      if (!actor) throw new Error("Backend actor is unavailable.");
      return actor.getSiteContent();
    },
    enabled: Boolean(actor) && !actorFetching,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  return {
    isHealthy: query.isSuccess,
    isChecking: actorFetching || query.isLoading,
  };
}
