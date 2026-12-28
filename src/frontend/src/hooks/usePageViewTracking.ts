import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";

import { useBackendActor } from "@/hooks/useBackendActor";
import {
  ANALYTICS_COLLECTION_ENABLED,
  CONSENT_CHANGE_EVENT,
  hasAnalyticsConsent,
} from "@/lib/consent";
import { isPrivateRoute } from "@/lib/seo";

/**
 * Records one aggregate page view only when analytics collection is explicitly
 * enabled and the visitor has consented. Private/admin routes are never counted.
 */
export function usePageViewTracking(): void {
  const { pathname } = useLocation();
  const { actor, isFetching } = useBackendActor();
  const [consentVersion, setConsentVersion] = useState(0);

  useEffect(() => {
    const onConsentChange = () => setConsentVersion((v) => v + 1);
    window.addEventListener(CONSENT_CHANGE_EVENT, onConsentChange);
    return () =>
      window.removeEventListener(CONSENT_CHANGE_EVENT, onConsentChange);
  }, []);

  useEffect(() => {
    void consentVersion;
    if (!ANALYTICS_COLLECTION_ENABLED) return;
    if (!actor || isFetching) return;
    if (isPrivateRoute(pathname)) return;
    if (!hasAnalyticsConsent()) return;

    void actor.recordPageView(pathname).catch(() => {
      // Analytics is best-effort; a failed count must never surface to the
      // visitor or interrupt navigation.
    });
  }, [actor, isFetching, pathname, consentVersion]);
}
