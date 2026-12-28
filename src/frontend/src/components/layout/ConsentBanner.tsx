import { useEffect, useState } from "react";

import { Container } from "@/components/layout/Container";
import { Button } from "@/components/ui/button";
import {
  ANALYTICS_COLLECTION_ENABLED,
  CONSENT_CHANGE_EVENT,
  type ConsentChoice,
  readConsent,
  writeConsent,
} from "@/lib/consent";

/**
 * First-visit analytics consent banner. It remains hidden while analytics
 * collection is disabled; asking for consent for an inactive feature is misleading.
 */
export function ConsentBanner() {
  const [choice, setChoice] = useState<ConsentChoice | null>(() =>
    readConsent(),
  );

  // Keep the banner in sync when the stored choice changes elsewhere
  // (footer link, another tab).
  useEffect(() => {
    function sync() {
      setChoice(readConsent());
    }
    window.addEventListener(CONSENT_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CONSENT_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  if (!ANALYTICS_COLLECTION_ENABLED || choice !== null) return null;

  function decide(next: ConsentChoice) {
    writeConsent(next);
    setChoice(next);
  }

  return (
    <section
      aria-label="Analytics consent"
      data-ocid="consent.banner"
      className="fixed inset-x-0 bottom-0 z-[70] border-t border-border bg-card shadow-elevated"
    >
      <Container>
        <div className="flex flex-col gap-4 py-5 md:flex-row md:items-center md:justify-between md:gap-8">
          <div className="max-w-2xl">
            <p className="eyebrow text-muted-foreground">Privacy</p>
            <p className="mt-2 text-sm leading-relaxed text-foreground">
              Ovanite offers optional, anonymous page-view counting to
              understand which pages are read. No advertising cookies or
              cross-site trackers are used. Accept to allow aggregate route
              counts, or decline to disable them.
            </p>
          </div>

          <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center">
            <Button
              type="button"
              variant="outline"
              className="rounded-sm"
              data-ocid="consent.decline_button"
              onClick={() => decide("declined")}
            >
              Decline
            </Button>
            <Button
              type="button"
              className="rounded-sm"
              data-ocid="consent.accept_button"
              onClick={() => decide("accepted")}
            >
              Accept
            </Button>
          </div>
        </div>
      </Container>
    </section>
  );
}
