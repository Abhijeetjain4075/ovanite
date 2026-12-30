import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { Breadcrumbs } from "@/components/layout/Breadcrumbs";
import { Container } from "@/components/layout/Container";
import { PageMeta } from "@/components/layout/PageMeta";
import {
  MicroBadge,
  PrimaryButton,
  SurfaceCard,
} from "@/components/shared/primitives";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  IntakeError,
  type SubmissionStatus as StatusRecord,
  fetchSubmissionStatus,
  isIntakeOpen,
} from "@/lib/intake";
import { formatBytes } from "@/lib/uploads";
import { validateEmail } from "@/lib/validation";

type LocationState = { reference?: string } | null;

function statusLabel(value: string): string {
  if (value === "approved") return "Approved";
  if (value === "rejected") return "Rejected";
  return "Pending review";
}

function statusClass(value: string): string {
  if (value === "approved") {
    return "border-success/40 bg-success/10 text-success";
  }
  if (value === "rejected") {
    return "border-destructive/40 bg-destructive/10 text-destructive";
  }
  return "border-warning/40 bg-warning/10 text-warning";
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

/**
 * Submitter status check.
 *
 * A visitor sees a submission only with its reference and the email used to
 * send it. The page shows the owner's review decision for the submission and
 * for each file. It never exposes a file id, storage key or download link.
 */
export default function SubmissionStatusPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as LocationState;
  const open = isIntakeOpen();
  const submittingRef = useRef(false);

  const [reference, setReference] = useState(state?.reference ?? "");
  const [email, setEmail] = useState("");
  const [errors, setErrors] = useState<{
    reference?: string;
    email?: string;
  }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [record, setRecord] = useState<StatusRecord | null>(null);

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
    if (reference.trim().length < 32) {
      next.reference = "Enter the full reference shown after you submitted.";
    }
    next.email = validateEmail(email);
    setErrors(next);
    if (Object.values(next).some((value) => value !== undefined)) return;

    submittingRef.current = true;
    setPending(true);
    try {
      const result = await fetchSubmissionStatus({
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

  return (
    <>
      <PageMeta
        title="Submission status"
        description="Check the review status of an Ovanite participant submission with its reference and email."
        noIndex
      />
      <Breadcrumbs
        items={[
          { label: "Home", to: "/" },
          { label: "Participants", to: "/participants" },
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
              <span className="eyebrow">Submission review</span>
            </div>
            <h1 className="mt-7 text-balance font-display text-4xl font-bold tracking-tight md:text-5xl">
              Check your submission status.
            </h1>
            <p className="mt-6 max-w-md text-pretty text-lg leading-relaxed text-muted-foreground">
              Enter the reference you received after submitting, and the email
              you used. You will see the review decision for the submission and
              for each file you sent.
            </p>
            <p className="mt-4 max-w-md text-sm text-muted-foreground">
              Only the person who has both the reference and the matching email
              can see a submission. The reference is shown once, so keep it
              private.
            </p>
          </div>

          <div className="lg:col-span-7">
            <SurfaceCard className="p-6 md:p-8">
              {!open ? (
                <div data-ocid="submission_status.closed_state">
                  <h2 className="font-display text-2xl font-semibold">
                    Status checks are not open on this deployment.
                  </h2>
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                    This deployment is not connected to a submission service, so
                    there is no status to show.
                  </p>
                </div>
              ) : (
                <form
                  noValidate
                  onSubmit={handleSubmit}
                  data-ocid="submission_status.form"
                  className="space-y-5"
                >
                  <div>
                    <Label htmlFor="status-reference" className="mb-2">
                      Reference
                    </Label>
                    <Input
                      id="status-reference"
                      name="reference"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="00000000-0000-4000-8000-000000000000"
                      value={reference}
                      onChange={(event) => setReference(event.target.value)}
                      aria-invalid={errors.reference ? true : undefined}
                      aria-describedby={
                        errors.reference ? "status-reference-error" : undefined
                      }
                      data-ocid="submission_status.reference_input"
                      className="h-11 rounded-sm font-mono text-xs"
                    />
                    {errors.reference ? (
                      <p
                        id="status-reference-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.reference}
                      </p>
                    ) : null}
                  </div>

                  <div>
                    <Label htmlFor="status-email" className="mb-2">
                      Email you used
                    </Label>
                    <Input
                      id="status-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      aria-invalid={errors.email ? true : undefined}
                      aria-describedby={
                        errors.email ? "status-email-error" : undefined
                      }
                      data-ocid="submission_status.email_input"
                      className="h-11 rounded-sm"
                    />
                    {errors.email ? (
                      <p
                        id="status-email-error"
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
                      data-ocid="submission_status.error_state"
                      className="border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
                    >
                      {failure}
                    </p>
                  ) : null}

                  <PrimaryButton
                    type="submit"
                    size="lg"
                    disabled={pending}
                    data-ocid="submission_status.submit_button"
                  >
                    {pending ? "Checking…" : "Check status"}
                  </PrimaryButton>
                </form>
              )}

              {record ? (
                <output
                  aria-live="polite"
                  data-ocid="submission_status.result"
                  className="mt-8 block border-t border-border pt-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="font-display text-2xl font-semibold">
                      {record.project ?? "Your submission"}
                    </h2>
                    <span
                      data-ocid="submission_status.submission_badge"
                      className={`border px-3 py-1 font-mono text-xs uppercase tracking-[0.12em] ${statusClass(record.reviewStatus)}`}
                    >
                      {statusLabel(record.reviewStatus)}
                    </span>
                  </div>
                  <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="eyebrow">Reference</dt>
                      <dd className="mt-1 break-all font-mono text-xs">
                        {record.reference}
                      </dd>
                    </div>
                    <div>
                      <dt className="eyebrow">Received</dt>
                      <dd className="mt-1 text-muted-foreground">
                        {formatDate(record.createdAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="eyebrow">Reviewed</dt>
                      <dd className="mt-1 text-muted-foreground">
                        {formatDate(record.reviewedAt)}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-6">
                    <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                      <span className="eyebrow">Files</span>
                      <MicroBadge>{record.files.length} attached</MicroBadge>
                    </div>
                    {record.files.length === 0 ? (
                      <p className="mt-4 text-sm text-muted-foreground">
                        No files were attached to this submission. The review
                        decision above is for the submission itself.
                      </p>
                    ) : (
                      <ul
                        data-ocid="submission_status.files_list"
                        className="mt-4 space-y-3"
                      >
                        {record.files.map((file, index) => (
                          <li
                            key={`${file.name}-${index}`}
                            data-ocid={`submission_status.file_item.${index + 1}`}
                            className="flex flex-wrap items-center justify-between gap-3 border border-border px-4 py-3"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {file.name}
                              </p>
                              <p className="mt-1 font-mono text-xs text-muted-foreground">
                                {formatBytes(file.size)}
                                {file.reviewedAt
                                  ? ` · reviewed ${formatDate(file.reviewedAt)}`
                                  : ""}
                              </p>
                            </div>
                            <span
                              data-ocid={`submission_status.file_badge.${index + 1}`}
                              className={`border px-3 py-1 font-mono text-xs uppercase tracking-[0.12em] ${statusClass(file.reviewStatus)}`}
                            >
                              {statusLabel(file.reviewStatus)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </output>
              ) : null}
            </SurfaceCard>
          </div>
        </div>
      </Container>
    </>
  );
}
