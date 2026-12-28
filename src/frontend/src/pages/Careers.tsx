import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Breadcrumbs } from "@/components/layout/Breadcrumbs";
import { Container } from "@/components/layout/Container";
import { PageMeta } from "@/components/layout/PageMeta";
import {
  MicroBadge,
  PrimaryButton,
  SecondaryButton,
  SurfaceCard,
} from "@/components/shared/primitives";
import {
  type PublicVacancy,
  fetchVacancies,
  isCareersOpen,
} from "@/lib/careers";

const PROCESS_STEPS = [
  {
    index: "01",
    title: "Application",
    detail:
      "Apply for a published vacancy with your experience, evidence links and an optional resume or portfolio file.",
  },
  {
    index: "02",
    title: "Completeness and evidence review",
    detail:
      "We check the application is complete and review the evidence you shared, including your precise contribution.",
  },
  {
    index: "03",
    title: "Assessment",
    detail:
      "Route A: submit an existing product you built. Route B: a small, bounded build brief. Both use the same published rubric.",
  },
  {
    index: "04",
    title: "Independent technical review",
    detail:
      "At least two reviewers score the work independently against the rubric. Material disagreement is adjudicated and recorded.",
  },
  {
    index: "05",
    title: "Interview and decision",
    detail:
      "A structured interview, then a documented human decision. Scores advise; people decide.",
  },
];

const PROTECTIONS = [
  "The candidate keeps their pre-existing and assessment-created intellectual property unless a separate written agreement says otherwise.",
  "Ovanite's assessment access is limited to evaluation. We do not deploy, sell, copy or incorporate your assessment work without an independently agreed legal basis and written permission.",
  "A bounded assessment is not a disguised source of free commercial development.",
  "We never execute candidate source code on the recruitment service. Reviews are manual and evidence-based.",
  "We ask only for what the process needs. Do not send identity documents, passwords, bank details or confidential third-party material.",
];

export function formatCompensation(compensation: {
  amount: number;
  currency: string;
}): string {
  const code = compensation.currency.trim().toUpperCase();
  try {
    const formatted = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      maximumFractionDigits: 0,
    }).format(compensation.amount);
    return `${formatted} per month`;
  } catch {
    return `${code} ${compensation.amount.toLocaleString()} per month`;
  }
}

function vacancyMeta(vacancy: PublicVacancy): string[] {
  const items: string[] = [];
  if (vacancy.employmentType) items.push(vacancy.employmentType);
  if (vacancy.location) items.push(vacancy.location);
  if (vacancy.workModel) items.push(vacancy.workModel);
  if (vacancy.compensation) {
    items.push(formatCompensation(vacancy.compensation));
  }
  return items;
}

/**
 * Public Careers landing page. It shows only vacancies an owner has approved
 * and published. When none are open it says so plainly and invents nothing.
 */
export default function Careers() {
  const open = isCareersOpen();
  const [vacancies, setVacancies] = useState<PublicVacancy[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!open) return;
    void reloadKey;
    const controller = new AbortController();
    setFailure(null);
    setVacancies(null);
    fetchVacancies({ signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted) setVacancies(list);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFailure(
          error instanceof Error
            ? error.message
            : "We could not load the open vacancies. Try again in a moment.",
        );
      });
    return () => {
      controller.abort();
    };
  }, [open, reloadKey]);

  return (
    <>
      <PageMeta
        title="Careers"
        description={
          open
            ? "Ovanite builds its own software products. See open roles, how we hire, and the evidence-based assessment process."
            : "Learn how Ovanite hires and evaluates builders. Applications are not currently open on this deployment."
        }
      />
      <Breadcrumbs items={[{ label: "Home", to: "/" }, { label: "Careers" }]} />

      <Container className="py-16 md:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-7">
            <div className="flex items-center gap-3 border-t border-border pt-4">
              <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
                01
              </span>
              <span className="eyebrow">Careers</span>
            </div>
            <h1 className="mt-7 text-balance font-display text-4xl font-bold tracking-tight md:text-5xl">
              Software, built to matter.
            </h1>
            <p className="mt-6 max-w-xl text-pretty text-lg leading-relaxed text-muted-foreground">
              Ovanite is a software company building its own digital products.
              We hire builders who take ownership of real engineering and
              product work.
            </p>
            <p className="mt-5 max-w-xl border-l-2 border-primary pl-4 font-display text-xl font-semibold tracking-tight">
              Build something real. Then show us.
            </p>
          </div>
          <div className="lg:col-span-5">
            <SurfaceCard className="p-6 md:p-8">
              <p className="eyebrow">What we look for</p>
              <ul className="mt-4 space-y-3 text-sm leading-relaxed text-muted-foreground">
                <li className="border-b border-border pb-3">
                  Builders who can turn a product requirement into working,
                  tested software.
                </li>
                <li className="border-b border-border pb-3">
                  Honest evidence: a live product, source access or a bounded
                  build, with your exact contribution stated.
                </li>
                <li className="border-b border-border pb-3">
                  Ownership of security, data integrity and operations, not only
                  interface work.
                </li>
                <li>
                  Clear written communication and willingness to explain
                  trade-offs and limitations.
                </li>
              </ul>
            </SurfaceCard>
          </div>
        </div>
      </Container>

      <section className="border-y border-border bg-muted/40">
        <Container className="py-16 md:py-20">
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
              02
            </span>
            <span className="eyebrow">Open vacancies</span>
          </div>
          <h2 className="mt-5 font-display text-3xl font-bold tracking-tight md:text-4xl">
            Roles open for applications.
          </h2>

          {!open ? (
            <p
              className="mt-6 max-w-2xl text-sm text-muted-foreground"
              data-ocid="careers.unavailable_state"
            >
              Applications are not open on this deployment. No vacancies can be
              received here.
            </p>
          ) : failure ? (
            <div
              role="alert"
              className="mt-6 max-w-2xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
              data-ocid="careers.error_state"
            >
              <p>{failure}</p>
              <SecondaryButton
                type="button"
                size="sm"
                className="mt-3"
                onClick={() => setReloadKey((value) => value + 1)}
                data-ocid="careers.retry_button"
              >
                Try again
              </SecondaryButton>
            </div>
          ) : vacancies === null ? (
            <output
              className="mt-6 block text-sm text-muted-foreground"
              data-ocid="careers.loading_state"
            >
              Loading open vacancies…
            </output>
          ) : vacancies.length === 0 ? (
            <p
              className="mt-6 max-w-2xl text-sm leading-relaxed text-muted-foreground"
              data-ocid="careers.empty_state"
            >
              No vacancies are open right now. Roles appear here only after
              Ovanite approves and publishes them.
            </p>
          ) : (
            <ul
              className="mt-8 grid gap-5 md:grid-cols-2"
              data-ocid="careers.vacancy_list"
            >
              {vacancies.map((vacancy, index) => {
                const meta = vacancyMeta(vacancy);
                return (
                  <li key={vacancy.slug}>
                    <SurfaceCard
                      interactive
                      className="flex h-full flex-col p-6"
                      data-ocid={`careers.vacancy_card.${index + 1}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <MicroBadge>Open</MicroBadge>
                        {meta.map((item) => (
                          <MicroBadge key={item}>{item}</MicroBadge>
                        ))}
                      </div>
                      <h3 className="mt-4 font-display text-xl font-semibold tracking-tight">
                        <Link
                          to={`/careers/${vacancy.slug}`}
                          className="rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                          data-ocid={`careers.vacancy_link.${index + 1}`}
                        >
                          {vacancy.title}
                        </Link>
                      </h3>
                      <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">
                        {vacancy.summary}
                      </p>
                      <div className="mt-5">
                        <PrimaryButton asChild size="sm">
                          <Link
                            to={`/careers/${vacancy.slug}`}
                            data-ocid={`careers.view_role_button.${index + 1}`}
                          >
                            View role
                          </Link>
                        </PrimaryButton>
                      </div>
                    </SurfaceCard>
                  </li>
                );
              })}
            </ul>
          )}
        </Container>
      </section>

      <Container className="py-16 md:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-5">
            <div className="flex items-center gap-3 border-t border-border pt-4">
              <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
                03
              </span>
              <span className="eyebrow">Process</span>
            </div>
            <h2 className="mt-5 font-display text-3xl font-bold tracking-tight md:text-4xl">
              How hiring works.
            </h2>
            <p className="mt-5 max-w-md text-sm leading-relaxed text-muted-foreground">
              Every stage is documented, and assessment scores guide human
              reviewers rather than replacing them. No automated model decides
              an outcome.
            </p>
            {open ? (
              <div className="mt-8">
                <SecondaryButton asChild>
                  <Link to="/careers/status" data-ocid="careers.status_link">
                    Check your application status
                  </Link>
                </SecondaryButton>
              </div>
            ) : null}
          </div>
          <ol className="space-y-4 lg:col-span-7">
            {PROCESS_STEPS.map((step) => (
              <li
                key={step.index}
                className="flex gap-5 border border-border bg-card p-5"
              >
                <span className="font-mono text-xs font-medium tracking-[0.2em] text-primary">
                  {step.index}
                </span>
                <div>
                  <h3 className="font-display text-lg font-semibold tracking-tight">
                    {step.title}
                  </h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                    {step.detail}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </Container>

      <section className="border-t border-border bg-muted/40">
        <Container className="py-16 md:py-20">
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <div className="flex items-center gap-3 border-t border-border pt-4">
                <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
                  04
                </span>
                <span className="eyebrow">Assessment and IP</span>
              </div>
              <h2 className="mt-5 font-display text-3xl font-bold tracking-tight md:text-4xl">
                Your work stays yours.
              </h2>
              <p className="mt-5 max-w-md text-sm leading-relaxed text-muted-foreground">
                Read the{" "}
                <Link to="/privacy" className="underline hover:text-foreground">
                  privacy notice
                </Link>{" "}
                for how application data is stored, retained and deleted.
              </p>
            </div>
            <ul className="space-y-3 lg:col-span-7">
              {PROTECTIONS.map((item) => (
                <li
                  key={item}
                  className="border border-border bg-card px-4 py-3 text-sm leading-relaxed"
                >
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </Container>
      </section>
    </>
  );
}
