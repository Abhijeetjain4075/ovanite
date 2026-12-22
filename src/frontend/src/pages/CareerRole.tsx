import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { Breadcrumbs } from "@/components/layout/Breadcrumbs";
import { Container } from "@/components/layout/Container";
import { PageMeta } from "@/components/layout/PageMeta";
import {
  MicroBadge,
  PrimaryButton,
  SecondaryButton,
  SurfaceCard,
} from "@/components/shared/primitives";
import { type PublicVacancy, fetchVacancy, isCareersOpen } from "@/lib/careers";

type RoleState =
  | { status: "loading" }
  | { status: "not_found" }
  | { status: "error"; message: string }
  | { status: "ready"; vacancy: PublicVacancy };

function BulletList({ items }: { items: string[] }) {
  return (
    <ul className="mt-3 space-y-2 text-sm leading-relaxed text-muted-foreground">
      {items.map((item) => (
        <li key={item} className="flex gap-3">
          <span
            aria-hidden="true"
            className="mt-2 h-1 w-1 shrink-0 rounded-full bg-primary"
          />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function Section({
  index,
  label,
  title,
  children,
}: {
  index: string;
  label: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-border pt-5">
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
          {index}
        </span>
        <span className="eyebrow">{label}</span>
      </div>
      <h2 className="mt-4 font-display text-2xl font-bold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One published vacancy. A draft or unknown slug shows a truthful not-open state. */
export default function CareerRole() {
  const { slug = "" } = useParams();
  const open = isCareersOpen();
  const [state, setState] = useState<RoleState>({ status: "loading" });

  useEffect(() => {
    if (!open) {
      setState({ status: "not_found" });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    fetchVacancy({ slug })
      .then((vacancy) => {
        if (!cancelled) setState({ status: "ready", vacancy });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (
          error instanceof Error &&
          "reason" in error &&
          (error as { reason?: string }).reason === "not_found"
        ) {
          setState({ status: "not_found" });
          return;
        }
        setState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "We could not load this vacancy. Try again in a moment.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [open, slug]);

  if (state.status === "loading") {
    return (
      <>
        <PageMeta title="Role" description="Open role at Ovanite." />
        <Breadcrumbs
          items={[
            { label: "Home", to: "/" },
            { label: "Careers", to: "/careers" },
            { label: "Role" },
          ]}
        />
        <Container className="py-16 md:py-24">
          <output className="block text-sm text-muted-foreground">
            Loading role…
          </output>
        </Container>
      </>
    );
  }

  if (state.status === "not_found" || state.status === "error") {
    return (
      <>
        <PageMeta
          title="Role"
          description="This vacancy is not open at Ovanite."
        />
        <Breadcrumbs
          items={[
            { label: "Home", to: "/" },
            { label: "Careers", to: "/careers" },
            { label: "Role" },
          ]}
        />
        <Container className="py-16 md:py-24">
          <div className="max-w-2xl border-t border-border pt-5">
            <span className="eyebrow">Vacancy</span>
            <h1 className="mt-6 font-display text-3xl font-bold tracking-tight md:text-4xl">
              This vacancy is not open.
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
              {state.status === "error"
                ? state.message
                : "It may have been closed, or it has not been published yet. Only approved vacancies are shown."}
            </p>
            <div className="mt-8">
              <SecondaryButton asChild>
                <Link to="/careers">Back to careers</Link>
              </SecondaryButton>
            </div>
          </div>
        </Container>
      </>
    );
  }

  const { vacancy } = state;
  return (
    <>
      <PageMeta title={vacancy.title} description={vacancy.summary} />
      <Breadcrumbs
        items={[
          { label: "Home", to: "/" },
          { label: "Careers", to: "/careers" },
          { label: vacancy.title },
        ]}
      />
      <Container className="py-16 md:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
              <span className="eyebrow">Open role</span>
              {vacancy.employmentType ? (
                <MicroBadge>{vacancy.employmentType}</MicroBadge>
              ) : null}
              {vacancy.location ? (
                <MicroBadge>{vacancy.location}</MicroBadge>
              ) : null}
              {vacancy.workModel ? (
                <MicroBadge>{vacancy.workModel}</MicroBadge>
              ) : null}
              {vacancy.compensation ? (
                <MicroBadge>
                  {vacancy.compensation.currency}{" "}
                  {vacancy.compensation.amount.toLocaleString("en-IN")} per
                  month
                </MicroBadge>
              ) : null}
            </div>
            <h1 className="mt-6 font-display text-4xl font-bold tracking-tight md:text-5xl">
              {vacancy.title}
            </h1>
            <p className="mt-6 text-lg leading-relaxed text-muted-foreground">
              {vacancy.summary}
            </p>
            <p className="mt-4 text-sm leading-relaxed">
              {vacancy.rolePurpose}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <PrimaryButton asChild size="lg">
                <Link
                  to={`/careers/${vacancy.slug}/apply`}
                  data-ocid="careers.apply_link"
                >
                  Apply for this role
                </Link>
              </PrimaryButton>
              <SecondaryButton asChild size="lg">
                <Link to="/careers/status">Check application status</Link>
              </SecondaryButton>
            </div>
          </div>
          <div className="lg:col-span-5">
            <SurfaceCard className="p-6 md:p-8">
              <p className="eyebrow">Role facts</p>
              <dl className="mt-4 space-y-3 text-sm">
                <div>
                  <dt className="font-medium">Compensation</dt>
                  <dd className="text-muted-foreground">
                    {vacancy.compensation
                      ? `${vacancy.compensation.currency} ${vacancy.compensation.amount.toLocaleString("en-IN")} per month`
                      : "Not yet confirmed for public display."}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Employment type</dt>
                  <dd className="text-muted-foreground">
                    {vacancy.employmentType ?? "Not yet confirmed."}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Location</dt>
                  <dd className="text-muted-foreground">
                    {vacancy.location ?? "Not yet confirmed."}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Work model</dt>
                  <dd className="text-muted-foreground">
                    {vacancy.workModel ?? "Not yet confirmed."}
                  </dd>
                </div>
              </dl>
              <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
                Ovanite does not invent or imply unconfirmed terms. Anything
                marked not yet confirmed will be published only after approval.
              </p>
            </SurfaceCard>
          </div>
        </div>
      </Container>

      <section className="border-y border-border bg-muted/40">
        <Container className="py-16 md:py-20">
          <div className="grid gap-10 lg:grid-cols-2">
            <Section
              index="01"
              label="Responsibilities"
              title="What you will own"
            >
              <BulletList items={vacancy.responsibilities} />
            </Section>
            <Section index="02" label="Required" title="Required skills">
              <BulletList items={vacancy.requiredSkills} />
            </Section>
            {vacancy.preferredSkills.length > 0 ? (
              <Section index="03" label="Preferred" title="Preferred skills">
                <BulletList items={vacancy.preferredSkills} />
              </Section>
            ) : null}
            <Section index="04" label="Evidence" title="Evidence we expect">
              <BulletList items={vacancy.evidenceExpectations} />
            </Section>
            <Section index="05" label="Criteria" title="Qualification criteria">
              <BulletList items={vacancy.qualificationCriteria} />
            </Section>
            <Section
              index="06"
              label="Assessment"
              title="Assessment expectations"
            >
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                {vacancy.assessmentExpectations}
              </p>
            </Section>
          </div>
        </Container>
      </section>

      <Container className="py-16 md:py-20">
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-6">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight">
              Ready to show your work?
            </h2>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">
              Build something real. Then show us. You can apply for this role
              with your evidence links and an optional file.
            </p>
          </div>
          <PrimaryButton asChild size="lg">
            <Link to={`/careers/${vacancy.slug}/apply`}>Apply now</Link>
          </PrimaryButton>
        </div>
      </Container>
    </>
  );
}
