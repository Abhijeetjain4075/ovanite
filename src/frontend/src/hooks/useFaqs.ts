import { useBackendActor } from "@/hooks/useBackendActor";
import type { Faq } from "@/types/content";
import { useQuery } from "@tanstack/react-query";

export const faqsQueryKey = ["faqs", "published"] as const;

/** Published FAQs in admin-defined order. */
export function useFaqs(limit = 12) {
  const { actor, isFetching } = useBackendActor();
  const safeLimit =
    Number.isInteger(limit) && limit >= 0 ? Math.trunc(limit) : 0;

  return useQuery<Faq[]>({
    queryKey: [...faqsQueryKey, safeLimit],
    queryFn: async () => {
      if (!actor || safeLimit === 0) return [];
      return actor.listPublishedFaqs(BigInt(safeLimit));
    },
    enabled: !!actor && !isFetching && safeLimit > 0,
  });
}
