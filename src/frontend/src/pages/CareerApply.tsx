import { useEffect, useRef, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApplicationOutcome,
  type PublicVacancy,
  fetchVacancy,
  isCareersOpen,
  submitApplication,
} from "@/lib/careers";
import { IntakeError, type IntakeFieldErrors } from "@/lib/intake";
import {
  ACCEPT_ATTRIBUTE,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  formatBytes,
  validateAttachmentSet,
} from "@/lib/uploads";
import { validateEmail, validateName } from "@/lib/validation";

type Field =
  | "fullName"
  | "email"
  | "phone"
  | "portfolioUrl"
  | "repositoryUrl"
  | "demoUrl"
  | "projectDescription"
  | "contribution"
  | "collaborationContext"
  | "assessmentRoute"
  | "technicalExplanation"
  | "availability"
  | "compensationExpectation"
  | "consent"
  | "vacancy";

function optionalHttps(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return "Use an https:// link.";
    if (parsed.username || parsed.password)
      return "Do not include credentials in the link.";
  } catch {
    return "Enter a valid https:// link.";
  }
  return undefined;
}

/**
 * Application form for one published vacancy. The service re-validates every
 * field, inspects file bytes, enforces rate limits and returns a reference only
 * after the application and its files are stored.
 */
export default function CareerApply() {
  const { slug = "" } = useParams();
  const open = isCareersOpen();
  const submittingRef = useRef(false);

  const [vacancy, setVacancy] = useState<PublicVacancy | null>(null);
  const [vacancyState, setVacancyState] = useState<
    "loading" | "ready" | "closed" | "error"
  >(open ? "loading" : "closed");
  const [reloadKey, setReloadKey] = useState(0);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [demoUrl, setDemoUrl] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [contribution, setContribution] = useState("");
  const [collaborationContext, setCollaborationContext] = useState("");
  const [assessmentRoute, setAssessmentRoute] = useState("");
  const [technicalExplanation, setTechnicalExplanation] = useState("");
  const [availability, setAvailability] = useState("");
  const [compensationExpectation, setCompensationExpectation] = useState("");
  const [consent, setConsent] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<ApplicationOutcome | null>(null);

  useEffect(() => {
    void slug;
    setOutcome(null);
    setFailure(null);
    setErrors({});
    setFileError(null);
    setFiles([]);
    setConsent(false);
    setVacancy(null);
  }, [slug]);

  useEffect(() => {
    if (!open) return;
    void reloadKey;
    const controller = new AbortController();
    setVacancyState("loading");
    fetchVacancy({ slug, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setVacancy(result);
        setVacancyState("ready");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const reason =
          error instanceof Error && "reason" in error
            ? (error as { reason?: string }).reason
            : "";
        setVacancyState(reason === "not_found" ? "closed" : "error");
      });
    return () => {
      controller.abort();
    };
  }, [open, slug, reloadKey]);

  function validate(): boolean {
    const next: Partial<Record<Field, string>> = {
      vacancy: vacancy ? undefined : "This vacancy is not open.",
      fullName: validateName(fullName),
      email: validateEmail(email),
      portfolioUrl: optionalHttps(portfolioUrl),
      repositoryUrl: optionalHttps(repositoryUrl),
      demoUrl: optionalHttps(demoUrl),
      projectDescription:
        projectDescription.trim().length < 20
          ? "Describe the project in at least 20 characters."
          : undefined,
      contribution:
        contribution.trim().length < 10
          ? "Describe your exact contribution (at least 10 characters)."
          : undefined,
      technicalExplanation:
        technicalExplanation.trim().length < 10
          ? "Explain the technical work (at least 10 characters)."
          : undefined,
      consent: consent ? undefined : "Please accept the privacy notice.",
    };
    setErrors(next);
    return Object.values(next).every((value) => value === undefined);
  }

  function applyServerErrors(fields: IntakeFieldErrors): void {
    if (typeof fields.files === "string") setFileError(fields.files);
    const mapped: Partial<Record<Field, string>> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (key !== "files" && typeof value === "string") {
        mapped[key as Field] = value;
      }
    }
    if (Object.keys(mapped).length > 0) setErrors(mapped);
  }

  function handleFiles(event: React.ChangeEvent<HTMLInputElement>): void {
    const picked = Array.from(event.target.files ?? []);
    if (picked.length === 0) return;
    const merged = [...files];
    for (const file of picked) {
      const duplicate = merged.some(
        (existing) =>
          existing.name === file.name &&
          existing.size === file.size &&
          existing.lastModified === file.lastModified,
      );
      if (!duplicate) merged.push(file);
    }
    const problem = validateAttachmentSet(merged);
    setFileError(problem ?? null);
    if (!problem) setFiles(merged);
    event.target.value = "";
  }

  function removeFile(index: number): void {
    const next = files.filter((_, position) => position !== index);
    setFiles(next);
    setFileError(validateAttachmentSet(next) ?? null);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;
    setFailure(null);
    if (!vacancy) return;
    if (!validate()) return;
    const attachmentProblem = validateAttachmentSet(files);
    if (attachmentProblem) {
      setFileError(attachmentProblem);
      return;
    }
    setFileError(null);
    submittingRef.current = true;
    setPending(true);
    try {
      const result = await submitApplication(
        {
          vacancySlug: vacancy.slug,
          fullName: fullName.trim(),
          email: email.trim(),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(portfolioUrl.trim() ? { portfolioUrl: portfolioUrl.trim() } : {}),
          ...(repositoryUrl.trim()
            ? { repositoryUrl: repositoryUrl.trim() }
            : {}),
          ...(demoUrl.trim() ? { demoUrl: demoUrl.trim() } : {}),
          projectDescription: projectDescription.trim(),
          contribution: contribution.trim(),
          ...(collaborationContext.trim()
            ? { collaborationContext: collaborationContext.trim() }
            : {}),
          ...(assessmentRoute
            ? {
                assessmentRoute: assessmentRoute as
                  | "existing_product"
                  | "controlled_build",
              }
            : {}),
          technicalExplanation: technicalExplanation.trim(),
          ...(availability.trim() ? { availability: availability.trim() } : {}),
          ...(compensationExpectation.trim()
            ? { compensationExpectation: compensationExpectation.trim() }
            : {}),
          consent: true,
        },
        { files },
      );
      setOutcome(result);
    } catch (error) {
      if (error instanceof IntakeError && error.reason === "invalid") {
        applyServerErrors(error.fields);
        setFailure("Please check the highlighted fields.");
      } else {
        setFailure(
          error instanceof Error
            ? error.message
            : "We could not accept your application. Nothing was submitted.",
        );
      }
    } finally {
      submittingRef.current = false;
      setPending(false);
    }
  }

  if (vacancyState !== "ready" && vacancyState !== "loading") {
    return (
      <>
        <PageMeta
          title="Apply"
          description="This vacancy is not open for applications."
          noIndex
        />
        <Breadcrumbs
          items={[
            { label: "Home", to: "/" },
            { label: "Careers", to: "/careers" },
            { label: "Apply" },
          ]}
        />
        <Container className="py-16 md:py-24">
          <div className="max-w-2xl border-t border-border pt-5">
            <span className="eyebrow">Applications</span>
            <h1 className="mt-6 font-display text-3xl font-bold tracking-tight md:text-4xl">
              This role is not open for applications.
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
              {vacancyState === "closed"
                ? "The vacancy may have been closed or not yet published. Nothing was submitted."
                : "We could not confirm the vacancy. Nothing was submitted. Try again in a moment."}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {vacancyState === "error" ? (
                <PrimaryButton
                  type="button"
                  onClick={() => setReloadKey((value) => value + 1)}
                  data-ocid="careers_apply.retry_button"
                >
                  Retry
                </PrimaryButton>
              ) : null}
              <SecondaryButton asChild>
                <Link to="/careers">Back to careers</Link>
              </SecondaryButton>
            </div>
          </div>
        </Container>
      </>
    );
  }

  if (vacancyState === "loading") {
    return (
      <>
        <PageMeta
          title="Apply"
          description="Apply for an open role at Ovanite."
          noIndex
        />
        <Container className="py-16 md:py-24">
          <output className="block text-sm text-muted-foreground">
            Loading vacancy…
          </output>
        </Container>
      </>
    );
  }

  return (
    <>
      <PageMeta
        title={vacancy ? `Apply — ${vacancy.title}` : "Apply"}
        description="Apply for an open role at Ovanite with your evidence links and an optional file."
        noIndex
      />
      <Breadcrumbs
        items={[
          { label: "Home", to: "/" },
          { label: "Careers", to: "/careers" },
          { label: vacancy?.title ?? "Role", to: `/careers/${slug}` },
          { label: "Apply" },
        ]}
      />
      <Container className="py-16 md:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="lg:col-span-5">
            <div className="flex items-center gap-3 border-t border-border pt-4">
              <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
                01
              </span>
              <span className="eyebrow">Application</span>
            </div>
            <h1 className="mt-7 text-balance font-display text-4xl font-bold tracking-tight md:text-5xl">
              Apply for {vacancy?.title ?? "this role"}.
            </h1>
            <p className="mt-6 max-w-md text-pretty text-lg leading-relaxed text-muted-foreground">
              Tell us what you built, what you personally did, and where we can
              see the evidence. A strong application is specific and honest.
            </p>
            <div className="mt-8 space-y-3 text-sm text-muted-foreground">
              <p>
                Do not send identity documents, passwords, bank details or
                confidential third-party material. Read the{" "}
                <Link to="/privacy" className="underline hover:text-foreground">
                  privacy notice
                </Link>{" "}
                before applying.
              </p>
              <p>
                You can track your stage with your reference and email on the{" "}
                <Link
                  to="/careers/status"
                  className="underline hover:text-foreground"
                >
                  status page
                </Link>
                .
              </p>
            </div>
          </div>

          <div className="lg:col-span-7">
            <SurfaceCard className="p-6 md:p-8">
              {outcome !== null ? (
                <output
                  aria-live="polite"
                  data-ocid="careers_apply.received_state"
                  className="block"
                >
                  <h2 className="font-display text-2xl font-semibold">
                    {outcome.status === "duplicate"
                      ? "We already have this application."
                      : "Application received."}
                  </h2>
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                    {outcome.status === "duplicate"
                      ? "An identical application already exists for this vacancy. There is no need to send it again."
                      : "Your application and files are stored. Keep the reference below private; you need it with your email to check your stage."}
                  </p>
                  {outcome.reference ? (
                    <p className="mt-4 break-all font-mono text-xs text-muted-foreground">
                      Reference: {outcome.reference}
                    </p>
                  ) : null}
                  {outcome.status === "received" &&
                  outcome.attachments &&
                  outcome.attachments.length > 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {outcome.attachments.length === 1
                        ? "1 attachment stored."
                        : `${outcome.attachments.length} attachments stored.`}
                    </p>
                  ) : null}
                  <div className="mt-6 flex flex-wrap gap-3">
                    {outcome.reference ? (
                      <PrimaryButton asChild>
                        <Link
                          to="/careers/status"
                          state={{ reference: outcome.reference }}
                          data-ocid="careers_apply.status_link"
                        >
                          Check application status
                        </Link>
                      </PrimaryButton>
                    ) : null}
                    <SecondaryButton asChild>
                      <Link to="/careers">Back to careers</Link>
                    </SecondaryButton>
                  </div>
                </output>
              ) : (
                <form
                  noValidate
                  onSubmit={handleSubmit}
                  data-ocid="careers_apply.form"
                  className="space-y-6"
                >
                  <div className="flex items-center justify-between gap-4">
                    <span className="eyebrow">Your details</span>
                    <MicroBadge>Open</MicroBadge>
                  </div>

                  {errors.vacancy ? (
                    <p role="alert" className="text-sm text-destructive">
                      {errors.vacancy}
                    </p>
                  ) : null}

                  <div className="grid gap-5 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="apply-fullName" className="mb-2">
                        Full name
                      </Label>
                      <Input
                        id="apply-fullName"
                        name="fullName"
                        autoComplete="name"
                        value={fullName}
                        onChange={(event) => setFullName(event.target.value)}
                        aria-invalid={errors.fullName ? true : undefined}
                        aria-describedby={
                          errors.fullName ? "apply-fullName-error" : undefined
                        }
                        className="h-11 rounded-sm"
                        data-ocid="careers_apply.fullName_input"
                      />
                      {errors.fullName ? (
                        <p
                          id="apply-fullName-error"
                          role="alert"
                          className="mt-2 text-sm text-destructive"
                        >
                          {errors.fullName}
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <Label htmlFor="apply-email" className="mb-2">
                        Email
                      </Label>
                      <Input
                        id="apply-email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        aria-invalid={errors.email ? true : undefined}
                        aria-describedby={
                          errors.email ? "apply-email-error" : undefined
                        }
                        className="h-11 rounded-sm"
                        data-ocid="careers_apply.email_input"
                      />
                      {errors.email ? (
                        <p
                          id="apply-email-error"
                          role="alert"
                          className="mt-2 text-sm text-destructive"
                        >
                          {errors.email}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid gap-5 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="apply-phone" className="mb-2">
                        Phone (optional)
                      </Label>
                      <Input
                        id="apply-phone"
                        name="phone"
                        type="tel"
                        autoComplete="tel"
                        value={phone}
                        onChange={(event) => setPhone(event.target.value)}
                        aria-invalid={errors.phone ? true : undefined}
                        aria-describedby={
                          errors.phone ? "apply-phone-error" : undefined
                        }
                        className="h-11 rounded-sm"
                        data-ocid="careers_apply.phone_input"
                      />
                      {errors.phone ? (
                        <p
                          id="apply-phone-error"
                          role="alert"
                          className="mt-2 text-sm text-destructive"
                        >
                          {errors.phone}
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <Label htmlFor="apply-availability" className="mb-2">
                        Availability (optional)
                      </Label>
                      <Input
                        id="apply-availability"
                        name="availability"
                        value={availability}
                        onChange={(event) =>
                          setAvailability(event.target.value)
                        }
                        aria-invalid={errors.availability ? true : undefined}
                        aria-describedby={
                          errors.availability
                            ? "apply-availability-error"
                            : undefined
                        }
                        placeholder="e.g. 30 days notice"
                        className="h-11 rounded-sm"
                        data-ocid="careers_apply.availability_input"
                      />
                      {errors.availability ? (
                        <p
                          id="apply-availability-error"
                          role="alert"
                          className="mt-2 text-sm text-destructive"
                        >
                          {errors.availability}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div>
                    <p className="eyebrow">Professional evidence</p>
                    <div className="mt-3 space-y-4">
                      <div>
                        <Label htmlFor="apply-portfolio" className="mb-2">
                          Portfolio or profile URL (optional)
                        </Label>
                        <Input
                          id="apply-portfolio"
                          name="portfolioUrl"
                          inputMode="url"
                          placeholder="https://"
                          value={portfolioUrl}
                          onChange={(event) =>
                            setPortfolioUrl(event.target.value)
                          }
                          aria-invalid={errors.portfolioUrl ? true : undefined}
                          aria-describedby={
                            errors.portfolioUrl
                              ? "apply-portfolio-error"
                              : undefined
                          }
                          className="h-11 rounded-sm"
                        />
                        {errors.portfolioUrl ? (
                          <p
                            id="apply-portfolio-error"
                            role="alert"
                            className="mt-2 text-sm text-destructive"
                          >
                            {errors.portfolioUrl}
                          </p>
                        ) : null}
                      </div>
                      <div className="grid gap-5 sm:grid-cols-2">
                        <div>
                          <Label htmlFor="apply-repository" className="mb-2">
                            Source repository URL (optional)
                          </Label>
                          <Input
                            id="apply-repository"
                            name="repositoryUrl"
                            inputMode="url"
                            placeholder="https://"
                            value={repositoryUrl}
                            onChange={(event) =>
                              setRepositoryUrl(event.target.value)
                            }
                            aria-invalid={
                              errors.repositoryUrl ? true : undefined
                            }
                            aria-describedby={
                              errors.repositoryUrl
                                ? "apply-repository-error"
                                : undefined
                            }
                            className="h-11 rounded-sm"
                            data-ocid="careers_apply.repository_input"
                          />
                          {errors.repositoryUrl ? (
                            <p
                              id="apply-repository-error"
                              role="alert"
                              className="mt-2 text-sm text-destructive"
                            >
                              {errors.repositoryUrl}
                            </p>
                          ) : null}
                        </div>
                        <div>
                          <Label htmlFor="apply-demo" className="mb-2">
                            Live product or demo URL (optional)
                          </Label>
                          <Input
                            id="apply-demo"
                            name="demoUrl"
                            inputMode="url"
                            placeholder="https://"
                            value={demoUrl}
                            onChange={(event) => setDemoUrl(event.target.value)}
                            aria-invalid={errors.demoUrl ? true : undefined}
                            aria-describedby={
                              errors.demoUrl ? "apply-demo-error" : undefined
                            }
                            className="h-11 rounded-sm"
                            data-ocid="careers_apply.demo_input"
                          />
                          {errors.demoUrl ? (
                            <p
                              id="apply-demo-error"
                              role="alert"
                              className="mt-2 text-sm text-destructive"
                            >
                              {errors.demoUrl}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div>
                        <Label htmlFor="apply-description" className="mb-2">
                          Technical project description
                        </Label>
                        <Textarea
                          id="apply-description"
                          name="projectDescription"
                          rows={5}
                          value={projectDescription}
                          onChange={(event) =>
                            setProjectDescription(event.target.value)
                          }
                          aria-invalid={
                            errors.projectDescription ? true : undefined
                          }
                          aria-describedby={
                            errors.projectDescription
                              ? "apply-description-error"
                              : undefined
                          }
                          className="min-h-28 rounded-sm"
                          data-ocid="careers_apply.description_textarea"
                        />
                        {errors.projectDescription ? (
                          <p
                            id="apply-description-error"
                            role="alert"
                            className="mt-2 text-sm text-destructive"
                          >
                            {errors.projectDescription}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <Label htmlFor="apply-contribution" className="mb-2">
                          Your precise contribution
                        </Label>
                        <Textarea
                          id="apply-contribution"
                          name="contribution"
                          rows={3}
                          value={contribution}
                          onChange={(event) =>
                            setContribution(event.target.value)
                          }
                          aria-invalid={errors.contribution ? true : undefined}
                          aria-describedby={
                            errors.contribution
                              ? "apply-contribution-error"
                              : undefined
                          }
                          className="min-h-20 rounded-sm"
                          data-ocid="careers_apply.contribution_textarea"
                        />
                        {errors.contribution ? (
                          <p
                            id="apply-contribution-error"
                            role="alert"
                            className="mt-2 text-sm text-destructive"
                          >
                            {errors.contribution}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <Label htmlFor="apply-collaboration" className="mb-2">
                          Team and collaboration context (optional)
                        </Label>
                        <Textarea
                          id="apply-collaboration"
                          name="collaborationContext"
                          rows={2}
                          value={collaborationContext}
                          onChange={(event) =>
                            setCollaborationContext(event.target.value)
                          }
                          aria-invalid={
                            errors.collaborationContext ? true : undefined
                          }
                          aria-describedby={
                            errors.collaborationContext
                              ? "apply-collaboration-error"
                              : undefined
                          }
                          className="min-h-16 rounded-sm"
                        />
                        {errors.collaborationContext ? (
                          <p
                            id="apply-collaboration-error"
                            role="alert"
                            className="mt-2 text-sm text-destructive"
                          >
                            {errors.collaborationContext}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div>
                    <p className="eyebrow">Assessment route</p>
                    <Label htmlFor="apply-route" className="mb-2 mt-3">
                      Preferred assessment route (optional)
                    </Label>
                    <select
                      id="apply-route"
                      name="assessmentRoute"
                      value={assessmentRoute}
                      onChange={(event) =>
                        setAssessmentRoute(event.target.value)
                      }
                      aria-invalid={errors.assessmentRoute ? true : undefined}
                      aria-describedby={
                        errors.assessmentRoute ? "apply-route-error" : undefined
                      }
                      className="h-11 w-full rounded-sm border border-input bg-background px-3 text-sm"
                      data-ocid="careers_apply.route_select"
                    >
                      <option value="">Decide with the reviewer</option>
                      <option value="existing_product">
                        Route A — existing product I built
                      </option>
                      <option value="controlled_build">
                        Route B — controlled build brief
                      </option>
                    </select>
                    {errors.assessmentRoute ? (
                      <p
                        id="apply-route-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.assessmentRoute}
                      </p>
                    ) : null}
                    <Label htmlFor="apply-explanation" className="mb-2 mt-4">
                      Technical explanation
                    </Label>
                    <Textarea
                      id="apply-explanation"
                      name="technicalExplanation"
                      rows={4}
                      value={technicalExplanation}
                      onChange={(event) =>
                        setTechnicalExplanation(event.target.value)
                      }
                      aria-invalid={
                        errors.technicalExplanation ? true : undefined
                      }
                      aria-describedby={
                        errors.technicalExplanation
                          ? "apply-explanation-error"
                          : undefined
                      }
                      className="min-h-24 rounded-sm"
                      data-ocid="careers_apply.explanation_textarea"
                    />
                    {errors.technicalExplanation ? (
                      <p
                        id="apply-explanation-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.technicalExplanation}
                      </p>
                    ) : null}
                    <Label htmlFor="apply-expectation" className="mb-2 mt-4">
                      Compensation expectation (optional)
                    </Label>
                    <Input
                      id="apply-expectation"
                      name="compensationExpectation"
                      value={compensationExpectation}
                      onChange={(event) =>
                        setCompensationExpectation(event.target.value)
                      }
                      aria-invalid={
                        errors.compensationExpectation ? true : undefined
                      }
                      aria-describedby={
                        errors.compensationExpectation
                          ? "apply-expectation-error"
                          : undefined
                      }
                      className="h-11 rounded-sm"
                    />
                    {errors.compensationExpectation ? (
                      <p
                        id="apply-expectation-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.compensationExpectation}
                      </p>
                    ) : null}
                  </div>

                  <div>
                    <Label htmlFor="apply-files" className="mb-2">
                      Resume, portfolio or evidence files (optional)
                    </Label>
                    <input
                      id="apply-files"
                      name="files"
                      type="file"
                      multiple
                      accept={ACCEPT_ATTRIBUTE}
                      onChange={handleFiles}
                      aria-describedby={
                        fileError
                          ? "apply-files-hint apply-files-error"
                          : "apply-files-hint"
                      }
                      aria-invalid={fileError ? true : undefined}
                      className="block w-full cursor-pointer rounded-sm border border-input bg-background px-3 py-2 text-sm file:mr-3 file:rounded-sm file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-secondary-foreground"
                      data-ocid="careers_apply.files_input"
                    />
                    <p
                      id="apply-files-hint"
                      className="mt-2 text-xs text-muted-foreground"
                    >
                      Up to {MAX_FILES} files, {formatBytes(MAX_FILE_BYTES)}{" "}
                      each and {formatBytes(MAX_TOTAL_BYTES)} in total. A PDF,
                      resume, zip or source file. Files are reviewed privately
                      and never published.
                    </p>
                    {fileError ? (
                      <p
                        id="apply-files-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {fileError}
                      </p>
                    ) : null}
                    {files.length > 0 ? (
                      <ul className="mt-3 space-y-2">
                        {files.map((file, index) => (
                          <li
                            key={`${file.name}-${file.size}-${index}`}
                            className="flex items-center justify-between gap-3 border border-border px-3 py-2 text-sm"
                          >
                            <span className="truncate">
                              {file.name}
                              <span className="ml-2 font-mono text-xs text-muted-foreground">
                                {formatBytes(file.size)}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => removeFile(index)}
                              className="text-xs text-muted-foreground underline hover:text-foreground"
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>

                  <div>
                    <label className="flex items-start gap-3 text-sm text-muted-foreground">
                      <input
                        type="checkbox"
                        name="consent"
                        checked={consent}
                        onChange={(event) => setConsent(event.target.checked)}
                        aria-invalid={errors.consent ? true : undefined}
                        aria-describedby={
                          errors.consent ? "apply-consent-error" : undefined
                        }
                        className="mt-1 h-4 w-4 rounded-sm border border-input"
                        data-ocid="careers_apply.consent_checkbox"
                      />
                      <span>
                        I have read the{" "}
                        <Link
                          to="/privacy"
                          className="underline hover:text-foreground"
                        >
                          privacy notice
                        </Link>{" "}
                        and agree to Ovanite storing this application and its
                        files for recruitment review.
                      </span>
                    </label>
                    {errors.consent ? (
                      <p
                        id="apply-consent-error"
                        role="alert"
                        className="mt-2 text-sm text-destructive"
                      >
                        {errors.consent}
                      </p>
                    ) : null}
                  </div>

                  {failure ? (
                    <p
                      role="alert"
                      className="border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
                      data-ocid="careers_apply.error_state"
                    >
                      {failure}
                    </p>
                  ) : null}

                  <PrimaryButton
                    type="submit"
                    size="lg"
                    disabled={pending}
                    data-ocid="careers_apply.submit_button"
                  >
                    {pending ? "Submitting…" : "Submit application"}
                  </PrimaryButton>
                </form>
              )}
            </SurfaceCard>
          </div>
        </div>
      </Container>
    </>
  );
}
