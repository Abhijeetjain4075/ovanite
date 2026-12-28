import { Link } from "react-router-dom";

import { OvaniteWordmark } from "@/components/brand/OvaniteMark";
import { Container } from "@/components/layout/Container";
import { useSiteContent } from "@/hooks/useSiteContent";
import { ANALYTICS_COLLECTION_ENABLED } from "@/lib/consent";
import { isIntakeOpen } from "@/lib/intake";
import { resolveSiteCopy } from "@/lib/siteCopy";

const FOOTER_NAV = [
  { label: "Products", to: "/products" },
  { label: "About", to: "/about" },
  { label: "Contact", to: "/contact" },
  { label: "Waitlist", to: "/waitlist" },
  { label: "Participants", to: "/participants" },
  { label: "Careers", to: "/careers" },
] as const;

// The footer Navigate group mirrors the primary navigation exactly.

const LEGAL_NAV = [
  { label: "Privacy", to: "/privacy" },
  { label: "Terms", to: "/terms" },
] as const;

export function Footer() {
  const { data: content } = useSiteContent();
  const year = new Date().getFullYear();
  const { footerText } = resolveSiteCopy(content);
  const intakeOpen = isIntakeOpen();

  return (
    <footer className="border-t border-border bg-ink text-ink-foreground">
      <Container>
        <div className="grid gap-12 py-16 md:grid-cols-12 md:py-20">
          <div className="md:col-span-5">
            <OvaniteWordmark
              markClassName="text-ink-foreground"
              textClassName="text-ink-foreground"
            />
            <p className="mt-5 max-w-sm text-sm leading-relaxed text-ink-foreground/70">
              {footerText}
            </p>
          </div>

          <nav aria-label="Footer" className="md:col-span-3">
            <h2 className="font-mono text-xs font-medium uppercase tracking-[0.22em] text-ink-foreground/75">
              Navigate
            </h2>
            <ul className="mt-5 space-y-3">
              {FOOTER_NAV.map((link) => (
                <li key={link.to}>
                  <Link
                    to={link.to}
                    data-ocid={`footer.${link.label.toLowerCase()}_link`}
                    className="rounded-sm text-sm text-ink-foreground/80 transition-colors hover:text-ink-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-foreground/60 focus-visible:ring-offset-2 focus-visible:ring-offset-ink"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <nav aria-label="Legal" className="md:col-span-2">
            <h2 className="font-mono text-xs font-medium uppercase tracking-[0.22em] text-ink-foreground/75">
              Legal
            </h2>
            <ul className="mt-5 space-y-3">
              {LEGAL_NAV.map((link) => (
                <li key={link.to}>
                  <Link
                    to={link.to}
                    data-ocid={`footer.${link.label.toLowerCase()}_link`}
                    className="rounded-sm text-sm text-ink-foreground/80 transition-colors hover:text-ink-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-foreground/60 focus-visible:ring-offset-2 focus-visible:ring-offset-ink"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <div className="md:col-span-2">
            <h2 className="font-mono text-xs font-medium uppercase tracking-[0.22em] text-ink-foreground/75">
              Availability
            </h2>
            <p className="mt-5 max-w-xs text-sm leading-relaxed text-ink-foreground/70">
              {intakeOpen
                ? "Contact, waitlist, participant, and careers intake are open."
                : "Contact and waitlist submissions are currently closed while the production systems are being verified."}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-4 border-t border-ink-foreground/15 py-8 text-xs text-ink-foreground/60 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-mono uppercase tracking-[0.16em]">
            © {year} Ovanite. All rights reserved.
          </p>
          <p>
            {ANALYTICS_COLLECTION_ENABLED
              ? "Optional page-view analytics requires consent."
              : "Page-view analytics is currently disabled."}
          </p>
        </div>
      </Container>
    </footer>
  );
}
