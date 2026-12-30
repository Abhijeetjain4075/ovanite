import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { Breadcrumbs } from "@/components/layout/Breadcrumbs";
import { Container } from "@/components/layout/Container";
import { PageMeta } from "@/components/layout/PageMeta";
import {
  MicroBadge,
  PrimaryButton,
  SecondaryButton,
  SurfaceCard,
} from "@/components/shared/primitives";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type ApplicationStatusRecord,
  fetchApplicationStatus,
  isCareersOpen,
} from "@/lib/careers";
import { IntakeError } from "@/lib/intake";
import { formatBytes } from "@/lib/uploads";
import { validateEmail } from "@/lib/validation";

type LocationState = { reference?: string } | null;

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

function ListBlock({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-5">
      <p className="eyebrow">{title}</p>
      <ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="flex gap-2.5">
            <span
              aria-hidden="true"
              className="mt-2 h-1 w-1 shrink-0 rounded-full bg-primary"
            />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Candidate status page. A record is shown only with the full reference and
 * the matching email. Internal notes, reviewer identities and scores are never
 * returned by the service, so they cannot appear here.
 */
export default function CareerStatus() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as LocationState;
  const open = isCareersOpen();
  const submittingRef = useRef(false);

  const [reference, setReference] = useState(state?.reference ?? "");
  const [email, setEmail] = useState("");
  const [errors, setErrors] = useState<{ reference?: string; email?: string }>(
    {},
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [record, setRecord] = useState<ApplicationStatusRecord | null>(null);

  useEffect(() => {
    if (state?.reference) {
      setReference(state.reference);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.pathname, navigate, state?.reference]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;
    setFailure(null);
    setRecord(null);
    const next: { reference?: string; email?: string } = {};
    if (reference.trim().length < 8) {
      next.reference = "Enter the full reference shown after you applied.";
    }
    next.email = validateEmail(email);
    setErrors(next);
    if (Object.values(next).some((value) => value !== undefined)) return;

    submittingRef.current = true;
    setPending(true);
    try {
      const result = await fetchApplicationStatus({
        reference: reference.trim(),
        email: email.trim(),
      });
      setRecord(result);
    } catch (error) {
      setFailure(
        error instanceof IntakeError
          ? error.message
          : "We could not check the status. Try again in a moment.",
      );
    } finally {
      submittingRef.current = false;
      setPending(false);
    }
  }

  const currentYear = new Date().getFullYear();

  return (
    <>
      <PageMeta
        title="Application status"
        description="Check the stage of an Ovanite careers application with its reference and the email used to apply."
        noIndex
      />
      <Breadcrumbs
        items={[
          { label: "Home", to: "/" },
          { label: "Careers", to: "/careers" },
          { label: "Status" },
        ]}
      />
      <Container className="py-16 md:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-5">
            <div className="flex items-center gap-3 border-t border-border pt-4">
              <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
                03
              </span>
              <span className="eyebrow">Application tracking</span>
            </div>
            <h1 className="mt-7 text-balance font-display text-4xl font-bold tracking-tight md:text-5xl">
              Check your application status.
            </h1>
            <p className="mt-6 max-w-md text-pretty text-lg leading-relaxed text-muted-foreground">
              Enter the reference you received after applying and the email you
              used. You will see your current stage, assessment instructions,
              updates and messages.
            </p>
            <p className="mt-4 max-w-md text-sm text-muted-foreground">
              Only someone with both the reference and the matching email can
              see an application. Internal notes and reviewer scores are never
              shown here.
            </p>
            <div className="mt-8">
              <SecondaryButton asChild>
                <Link to="/careers">Back to careers</Link>
              </SecondaryButton>
            </div>
          </div>

          <div className="lg:col-span-7">
            <SurfaceCard className="p-6 md:p-8">
              {!open ? (
                <div data-ocid="career_status.closed_state">
                  <h2 className="font-display text-2xl font-semibold">
                    Status checks are not open on this deployment.
                  </h2>
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                    This deployment is not connected to the careers service, so
                    there is no status to show.
                  </p>
                </div>
              ) : (
                <form
                  noValidate
                  onSubmit={handleSubmit}
                  data-ocid="career_status.form"
                  className="space-y-5"
                >
                  <div>
                    <Label htmlFor="career-status-reference" className="mb-2">
                      Application reference
                    </Label>
                    <Input
                      id="career-status-reference"
                      name="reference"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={`OVA-${currentYear}-FSE-XXXXXXXX`}
                      value={reference}
                      onChange={(event) => setReference(event.target.value)}
                      aria-invalid={errors.reference ? true : undefined}
                      aria-describedby={
                        errors.reference
                          ? "career-status-reference-error"
                          : undefined
                      }
                      className="h-11 rounded-sm font-mono text-xs"
                      data-ocid="career_status.reference_input"
                    />
                    {errors.reference ? (
                      <p
                        id="career-status-reference-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.reference}
                      </p>
                    ) : null}
                  </div>
                  <div>
                    <Label htmlFor="career-status-email" className="mb-2">
                      Email you applied with
                    </Label>
                    <Input
                      id="career-status-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      aria-invalid={errors.email ? true : undefined}
                      aria-describedby={
                        errors.email ? "career-status-email-error" : undefined
                      }
                      className="h-11 rounded-sm"
                      data-ocid="career_status.email_input"
                    />
                    {errors.email ? (
                      <p
                        id="career-status-email-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.email}
                      </p>
                    ) : null}
                  </div>
                  {failure ? (
                    <p
                      role="alert"
                      className="border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
                      data-ocid="career_status.error_state"
                    >
                      {failure}
                    </p>
                  ) : null}
                  <PrimaryButton
                    type="submit"
                    size="lg"
                    disabled={pending}
                    data-ocid="career_status.submit_button"
                  >
                    {pending ? "Checking…" : "Check status"}
                  </PrimaryButton>
                </form>
              )}

              {record ? (
                <output
                  aria-live="polite"
                  data-ocid="career_status.result"
                  className="mt-8 block border-t border-border pt-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-2xl font-semibold">
                        {record.vacancy.title ?? "Your application"}
                      </h2>
                      <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                        {record.reference}
                      </p>
                    </div>
                    <MicroBadge data-ocid="career_status.stage_badge">
                      {record.stageLabel}
                    </MicroBadge>
                  </div>
                  <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="eyebrow">Submitted</dt>
                      <dd className="mt-1 text-muted-foreground">
                        {formatDate(record.createdAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="eyebrow">Last updated</dt>
                      <dd className="mt-1 text-muted-foreground">
                        {formatDate(record.updatedAt)}
                      </dd>
                    </div>
                  </dl>

                  {record.assessment ? (
                    <section className="mt-6 border border-border bg-muted/40 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-display text-lg font-semibold">
                          {record.assessment.title}
                        </h3>
                        <MicroBadge>
                          {record.assessment.route === "existing_product"
                            ? "Route A — existing product"
                            : "Route B — controlled build"}
                        </MicroBadge>
                      </div>
                      {record.assessment.dueAt ? (
                        <p className="mt-2 text-sm text-muted-foreground">
                          Deadline: {formatDate(record.assessment.dueAt)}
                        </p>
                      ) : null}
                      <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed">
                        {record.assessment.scope}
                      </p>
                      <ListBlock
                        title="Workflows"
                        items={record.assessment.workflows}
                      />
                      <ListBlock
                        title="Acceptance criteria"
                        items={record.assessment.acceptanceCriteria}
                      />
                      <ListBlock
                        title="Technical expectations"
                        items={record.assessment.technicalExpectations}
                      />
                      <ListBlock
                        title="Security expectations"
                        items={record.assessment.securityExpectations}
                      />
                      <ListBlock
                        title="Required submission artefacts"
                        items={record.assessment.requiredArtifacts}
                      />
                      {record.assessment.rules ? (
                        <div className="mt-5">
                          <p className="eyebrow">IP and assessment terms</p>
                          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                            {record.assessment.rules}
                          </p>
                        </div>
                      ) : null}
                    </section>
                  ) : null}

                  <div className="mt-6">
                    <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                      <span className="eyebrow">Stage history</span>
                      <MicroBadge>{record.events.length} events</MicroBadge>
                    </div>
                    <ol className="mt-3 space-y-2">
                      {record.events.map((event, index) => (
                        <li
                          key={`${event.createdAt}-${index}`}
                          className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 pb-2 text-sm last:border-b-0"
                        >
                          <span>{event.stageLabel}</span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {formatDate(event.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>

                  {record.messages.length > 0 ? (
                    <div className="mt-6">
                      <p className="eyebrow">Messages</p>
                      <ul className="mt-3 space-y-3">
                        {record.messages.map((message, index) => (
                          <li
                            key={`${message.createdAt}-${index}`}
                            className="border border-border p-3"
                          >
                            <p className="text-sm font-medium">
                              {message.subject}
                            </p>
                            <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                              {message.body}
                            </p>
                            <p className="mt-2 font-mono text-xs text-muted-foreground">
                              {formatDate(message.createdAt)}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {record.attachments.length > 0 ? (
                    <div className="mt-6">
                      <p className="eyebrow">Files you sent</p>
                      <ul className="mt-2 space-y-1.5 text-sm">
                        {record.attachments.map((file, index) => (
                          <li
                            key={`${file.name}-${index}`}
                            className="flex items-center justify-between gap-3 border-b border-border/60 pb-1.5"
                          >
                            <span className="truncate">{file.name}</span>
                            <span className="font-mono text-xs text-muted-foreground">
                              {formatBytes(file.size)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </output>
              ) : null}
            </SurfaceCard>
          </div>
        </div>
      </Container>
    </>
  );
}
