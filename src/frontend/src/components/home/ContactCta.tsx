import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";

import { Container } from "@/components/layout/Container";
import { PrimaryButton, SecondaryButton } from "@/components/shared/primitives";
import { isIntakeOpen } from "@/lib/intake";

/** Closing call to action with links tailored to current intake status. */
export function ContactCta() {
  const intakeOpen = isIntakeOpen();

  return (
    <section
      data-ocid="home.contact_cta_section"
      className="bg-ink text-ink-foreground"
    >
      <Container>
        <div className="grid gap-10 py-20 md:grid-cols-12 md:py-28">
          <div className="md:col-span-7">
            <div className="flex items-baseline gap-3 border-t border-ink-foreground/20 pt-4">
              <span className="font-mono text-xs font-medium tracking-[0.22em] text-accent">
                06
              </span>
              <span className="font-mono text-xs font-medium uppercase tracking-[0.22em] text-ink-foreground/60">
                Get in touch
              </span>
            </div>
            <h2 className="mt-8 text-balance font-display text-3xl font-bold tracking-tight md:text-5xl">
              Let&rsquo;s build something that matters.
            </h2>
          </div>

          <div className="flex flex-col justify-end md:col-span-5">
            <p className="max-w-md text-pretty text-lg leading-relaxed text-ink-foreground/70">
              {intakeOpen
                ? "Contact and waitlist intake are open. Reach out directly, or explore our approach and products in development."
                : "Contact and waitlist intake are currently closed while production systems are being verified. Explore our approach and products in development in the meantime."}
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <PrimaryButton asChild size="lg">
                <Link to="/products" data-ocid="home.products_cta_button">
                  View products
                  <ArrowRight aria-hidden="true" className="h-4 w-4" />
                </Link>
              </PrimaryButton>
              <SecondaryButton
                asChild
                size="lg"
                className="border-ink-foreground/25 bg-transparent text-ink-foreground hover:bg-ink-foreground/10 hover:text-ink-foreground"
              >
                <Link
                  to={intakeOpen ? "/contact" : "/about"}
                  data-ocid="home.about_cta_button"
                >
                  {intakeOpen ? "Contact Ovanite" : "Learn about Ovanite"}
                </Link>
              </SecondaryButton>
            </div>
          </div>
        </div>
      </Container>
    </section>
  );
}
