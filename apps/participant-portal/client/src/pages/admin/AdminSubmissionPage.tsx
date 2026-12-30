import { useEffect, useState } from "react";
import { useLocation, useParams } from "wouter";
import { ArrowLeft, ArrowUpRight, Check, CheckCircle2, Circle, Clock3, ExternalLink, FileText, LockKeyhole, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { safeHttpUrl, safeMailto } from "@/lib/safeUrl";
import { trpc } from "@/lib/trpc";

const dateLabel = (value: Date | string | null | undefined) => value ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
const statusLabel = (value: string) => value.replaceAll("_", " ");
const validationChecks = [
  { id: "evidence_links_reviewed", label: "Evidence links reviewed" },
  { id: "problem_scope_reviewed", label: "Problem and scope are clear" },
  { id: "rights_declaration_reviewed", label: "Rights declarations are recorded" },
  { id: "duplicate_check_completed", label: "Duplicate check completed" },
  { id: "terms_version_current", label: "Accepted terms version is present" },
];
const materialFields = [
  ["repositoryUrl", "Repository"], ["liveUrl", "Live demo"], ["documentationUrl", "Documentation"], ["demoVideoUrl", "Demo video"],
] as const;

const DEFAULT_VALIDATION_CHECKS: Record<string, boolean> = Object.fromEntries(
  validationChecks.map(item => [item.id, false]),
);

function normalizeValidationChecks(raw: Record<string, boolean> | undefined): Record<string, boolean> {
  const next: Record<string, boolean> = { ...DEFAULT_VALIDATION_CHECKS };
  if (raw) {
    for (const item of validationChecks) {
      if (typeof raw[item.id] === "boolean") next[item.id] = raw[item.id];
    }
  }
  return next;
}

function isAssessableGitHubUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      (host !== "github.com" && host !== "www.github.com") ||
      url.port || url.username || url.password || url.search
    ) {
      return false;
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2) return false;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, "");
    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) &&
      /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(repo) &&
      repo !== "." && repo !== ".." && !repo.endsWith(".");
  } catch {
    return false;
  }
}

export default function AdminSubmissionPage() {
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const query = trpc.portal.admin.detail.useQuery({ id: id ?? "" }, { enabled: Boolean(id), retry: false });
  const rubricQuery = trpc.portal.admin.rubricVersions.useQuery();
  const validationMutation = trpc.portal.admin.saveValidation.useMutation();
  const advanceMutation = trpc.portal.admin.advance.useMutation();
  const evaluationMutation = trpc.portal.admin.saveEvaluation.useMutation();
  const assessmentMutation = trpc.portal.admin.requestAutomatedAssessment.useMutation();
  const reconcileAssessmentMutation = trpc.portal.admin.reconcileStaleAutomatedAssessmentRuns.useMutation();
  const cancelAssessmentMutation = trpc.portal.admin.cancelAutomatedAssessmentRun.useMutation();
  const assessmentRunsQuery = trpc.portal.admin.automatedAssessmentRuns.useQuery(
    { id: id ?? "" },
    {
      enabled: Boolean(id), retry: false,
      refetchInterval: query => query.state.data?.some(run => ["queued", "dispatched", "running"].includes(run.status)) ? 5000 : false,
    },
  );
  const [checks, setChecks] = useState<Record<string, boolean>>(() => ({ ...DEFAULT_VALIDATION_CHECKS }));
  const [validationNotes, setValidationNotes] = useState("");
  const [validationDirty, setValidationDirty] = useState(false);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [criterionNotes, setCriterionNotes] = useState<Record<string, string>>({});
  const [evaluationNotes, setEvaluationNotes] = useState("");
  const [pinnedRubricVersion, setPinnedRubricVersion] = useState<string | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const latestValidationCandidate = query.data?.validations[0]?.result;
  useEffect(() => {
    if (!latestValidationCandidate || validationDirty) return;
    setChecks(normalizeValidationChecks(latestValidationCandidate.checks));
    setValidationNotes(latestValidationCandidate.notes ?? "");
  }, [latestValidationCandidate?.id, validationDirty]);
  const role = user?.portalRole ?? "participant";
  const canReview = role === "owner" || role === "editor";
  const isOwner = role === "owner";

  async function refresh() {
    await Promise.all([
      utils.portal.admin.detail.invalidate({ id: id ?? "" }),
      utils.portal.admin.queue.invalidate(),
      utils.portal.admin.evaluationQueue.invalidate(),
      utils.portal.admin.automatedAssessmentRuns.invalidate({ id: id ?? "" }),
    ]);
  }
  async function advance(to: "validation" | "evaluation" | "eligible" | "not_eligible" | "selected" | "rejected" | "archived") {
    setError(""); setMessage("");
    const confirmMessages: Partial<Record<typeof to, string>> = {
      eligible: "Mark this submission as eligible? This decision is permanently appended to the audit trail.",
      not_eligible: "Mark this submission as not eligible? This decision is permanently appended to the audit trail.",
      selected: "Select this project? This decision is permanently appended to the audit trail.",
      rejected: "Record a rejection for this submission? This decision is permanently appended to the audit trail.",
      archived: "Archive this record? It will remain available in the audit trail but leave the active review workflow.",
    };
    const confirmMessage = confirmMessages[to];
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    try {
      await advanceMutation.mutateAsync({ id: id ?? "", to, note: decisionNote || undefined });
      setMessage(`Status recorded: ${statusLabel(to)}.`);
      setDecisionNote("");
      await refresh();
    } catch (problem) { setError(problem instanceof Error ? problem.message : "The status change could not be recorded."); }
  }
  async function saveValidation() {
    setError(""); setMessage("");
    try {
      const normalized = normalizeValidationChecks(checks);
      const result = await validationMutation.mutateAsync({ id: id ?? "", checks: normalized, notes: validationNotes || undefined });
      setChecks(normalized);
      setValidationDirty(false);
      setMessage(`Validation recorded: ${result.outcome}.`);
      await refresh();
    } catch (problem) { setError(problem instanceof Error ? problem.message : "Validation could not be saved."); }
  }
  async function requestAutomatedAssessment() {
    setError(""); setMessage("");
    if (!window.confirm(
      "Run a static security and dependency scan of the submitted public GitHub repository at its current default-branch commit? The worker scans a pinned commit and does not run the candidate's build scripts or tests."
    )) return;
    try {
      const result = await assessmentMutation.mutateAsync({ id: id ?? "" });
      setMessage(result.reused
        ? `An assessment is already active for commit ${result.sourceSha.slice(0, 12)}.`
        : `Static assessment ${result.status} for ${result.sourceRepository} at ${result.sourceSha.slice(0, 12)}.`);
      await assessmentRunsQuery.refetch();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The static assessment could not be requested.");
    }
  }

  async function recoverStaleAssessments() {
    setError(""); setMessage("");
    try {
      const result = await reconcileAssessmentMutation.mutateAsync({ id: id ?? "" });
      setMessage(result.recovered.length
        ? `Recovered ${result.recovered.length} stale assessment run(s). A new scan can be requested.`
        : "No stale assessment runs were found.");
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Stale assessment runs could not be recovered.");
    }
  }
  async function cancelAssessmentRun(runId: string) {
    setError(""); setMessage("");
    if (!window.confirm(
      "Mark this assessment run as cancelled? Cancel the GitHub workflow first if it is still running. A late callback from the same workflow run is rejected."
    )) return;
    try {
      await cancelAssessmentMutation.mutateAsync({ id: id ?? "", runId });
      setMessage("Assessment run marked cancelled. A new scan can be requested.");
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The assessment run could not be cancelled.");
    }
  }

  async function saveEvaluation() {
    setError(""); setMessage("");
    const activeIds = new Set(publishedRubric?.criteria.map(criterion => criterion.id) ?? []);
    const prunedNotes: Record<string, string> = {};
    for (const [key, value] of Object.entries(criterionNotes)) {
      if (activeIds.has(key)) prunedNotes[key] = value;
    }
    const activeRubricVersion = pinnedRubricVersion ?? publishedRubric?.version;
    if (pinnedRubricVersion && publishedRubric?.version && pinnedRubricVersion !== publishedRubric.version) {
      setError(`The published rubric changed from ${pinnedRubricVersion} to ${publishedRubric.version}. Reload the rubric before saving.`);
      return;
    }
    try {
      const result = await evaluationMutation.mutateAsync({
        id: id ?? "",
        rubricVersion: activeRubricVersion,
        scores,
        criterionNotes: prunedNotes,
        notes: evaluationNotes || undefined,
      });
      setMessage(`Evaluation saved · weighted score ${result.overallScore}/5 using rubric ${result.rubricVersion}.`);
      setScores({}); setCriterionNotes({}); setEvaluationNotes(""); setPinnedRubricVersion(null);
      await refresh();
    } catch (problem) { setError(problem instanceof Error ? problem.message : "The evaluation could not be saved."); }
  }

  if (query.isLoading) return <div className="page-wrap"><div className="loading-panel" role="status"><span className="loading-line" />Loading the review record…</div></div>;
  if (query.error || !query.data) return <div className="page-wrap"><div className="page-intro"><div><p className="eyebrow mono">OVANITE REVIEW / UNAVAILABLE</p><h1>Record not found.</h1><p className="intro-copy">This record could not be loaded in the review workspace.</p></div></div><button className="button button-secondary" type="button" onClick={() => navigate("/admin/submissions")}><ArrowLeft size={14} /> Back to queue</button></div>;

  const { submission, acceptedTerms, validations, evaluations, decisions, events } = query.data;
  const publishedRubric = rubricQuery.data?.versions.find(rubric => rubric.status === "published");
  const rubricDrifted = Boolean(pinnedRubricVersion && publishedRubric?.version && pinnedRubricVersion !== publishedRubric.version);
  const latestValidation = validations[0]?.result;
  const isEvaluating = submission.status === "evaluation";
  const evaluated = evaluations.length > 0;
  const scoresComplete = Boolean(publishedRubric?.criteria.length) && publishedRubric!.criteria.every(criterion => scores[criterion.id] !== undefined);
  const weightedPreview = publishedRubric && scoresComplete ? Math.round(publishedRubric.criteria.reduce((sum, criterion) => sum + (scores[criterion.id] ?? 0) * criterion.weight, 0) / 100) : null;
  const activeActions = submission.status === "terms_accepted" || submission.status === "validation" || submission.status === "evaluation" || submission.status === "eligible" || submission.status === "not_eligible";
  const participantEmail = query.data.userEmail || submission.participantEmail;
  const mailtoHref = safeMailto(participantEmail);
  const safeProfileUrl = safeHttpUrl(submission.profileUrl);
  const safeRepositoryUrl = safeHttpUrl(submission.repositoryUrl);
  const hasAssessableRepo = isAssessableGitHubUrl(submission.repositoryUrl);

  return (
    <div className="page-wrap">
      <div className="detail-backline"><button className="text-link back-button" type="button" onClick={() => navigate("/admin/submissions")}><ArrowLeft size={14} /> Submission queue</button><span className="mono record-id">{submission.id}</span></div>
      <div className="page-intro detail-intro intro-rule"><div><p className="eyebrow"><span className="marker" /> REVIEW WORKSPACE / {submission.category || "PROJECT"}</p><h1>{submission.projectName || "Untitled project"}</h1><p className="intro-copy">{submission.shortDescription || "No short description was provided."}</p></div><span className={`status-pill status-${submission.status}`}>{statusLabel(submission.status)}</span></div>
      {message && <div className="success-banner" role="status"><CheckCircle2 size={16} />{message}</div>}{error && <div className="inline-error request-error" role="alert">{error}</div>}
      <div className="admin-review-grid">
        <div className="review-primary">
          <section className="detail-panel"><div className="panel-heading"><div><p className="eyebrow mono">PROJECT EVIDENCE</p><h2>Submission materials</h2></div><span className="mono panel-count">{materialFields.filter(([key]) => Boolean(submission[key])).length} LINKS</span></div><p className="review-problem"><span className="mono">PROBLEM</span>{submission.problemSolved || "Not provided"}</p><div className="evidence-list">{materialFields.map(([key, label]) => { const value = submission[key]; const href = safeHttpUrl(value); return href ? <a key={key} className="evidence-link" href={href} target="_blank" rel="noopener noreferrer"><span><ExternalLink size={15} /></span><span><strong>{label}</strong><small>{value}</small></span><ArrowUpRight size={15} /></a> : null; })}</div><div className="review-meta-grid"><div><span>Technology stack</span><strong>{submission.technologyStack || "—"}</strong></div><div><span>Project status</span><strong>{submission.projectStatus || "—"}</strong></div></div></section>

          <section className="detail-panel"><div className="panel-heading"><div><p className="eyebrow mono">PARTICIPANT DECLARATIONS</p><h2>Acceptance record</h2></div><LockKeyhole size={16} /></div><div className="review-meta-grid"><div><span>Terms version</span><strong className="mono">{submission.termsVersion || "—"}</strong></div><div><span>Accepted at</span><strong>{dateLabel(submission.termsAcceptedAt)}</strong></div><div><span>Submission received</span><strong>{dateLabel(submission.submittedAt)}</strong></div><div><span>Authenticated participant</span><strong>{query.data.userName || submission.participantName || "—"}</strong></div></div><div className="staff-declarations">{Object.entries(submission.declarations ?? {}).map(([key, accepted]) => <div key={key}><span className={accepted ? "check-dot checked" : "check-dot"}>{accepted ? <Check size={11} /> : <Circle size={11} />}</span><span>{key.replaceAll(/([A-Z])/g, " $1").replace(/^./, letter => letter.toUpperCase())}</span><strong>{accepted ? "Accepted" : "Not accepted"}</strong></div>)}</div>{acceptedTerms && <details className="accepted-terms"><summary><FileText size={14} /> View immutable accepted terms · {acceptedTerms.version}</summary><div><h3>{acceptedTerms.title}</h3><pre>{acceptedTerms.content}</pre></div></details>}</section>

          {submission.status === "validation" && <section className="detail-panel workflow-panel"><div className="panel-heading"><div><p className="eyebrow mono">01 / VALIDATION</p><h2>Record validation checks</h2></div><span className="status-pill status-validation">Manual review</span></div><p className="section-copy">These checks are recorded by a reviewer. The portal does not fetch participant URLs or execute submitted code.</p><div className="validation-checks">{validationChecks.map(item => <label key={item.id} className="check-row"><input type="checkbox" checked={Boolean(checks[item.id])} onChange={event => { setValidationDirty(true); setChecks(current => ({ ...current, [item.id]: event.target.checked })); }} disabled={!canReview} /><span>{item.label}</span></label>)}</div><label className="field-label" htmlFor="validation-notes">Validation notes</label><textarea id="validation-notes" value={validationNotes} onChange={event => { setValidationDirty(true); setValidationNotes(event.target.value); }} rows={3} maxLength={5000} placeholder="Document the outcome or follow-up needed" disabled={!canReview} /><div className="wizard-actions"><span>{latestValidation && `Latest result: ${latestValidation.outcome} · ${dateLabel(latestValidation.createdAt)}`}</span><button className="button button-primary" type="button" onClick={() => void saveValidation()} disabled={!canReview || validationMutation.isPending}>{validationMutation.isPending ? "Saving…" : "Record validation"}<Save size={14} /></button></div>{latestValidation && <div className={`validation-result ${latestValidation.outcome}`}><strong>Latest validation: {latestValidation.outcome}</strong><span>To move forward, the most recent validation must pass.</span></div>}</section>}

          {isEvaluating && <section className="detail-panel workflow-panel"><div className="panel-heading"><div><p className="eyebrow mono">02 / STRUCTURED EVALUATION</p><h2>Evaluate against the rubric</h2></div><span className="status-pill status-evaluation">In evaluation</span></div>{rubricDrifted && <div className="inline-error request-error" role="alert">The published rubric changed from {pinnedRubricVersion} to {publishedRubric?.version}. <button className="text-link" type="button" onClick={() => { setScores({}); setCriterionNotes({}); setPinnedRubricVersion(publishedRubric?.version ?? null); }}>Reset scores for new rubric</button></div>}{publishedRubric ? <><p className="section-copy">Use the published rubric version <span className="mono">{publishedRubric.version}</span>. Score each dimension from 0–5 and note evidence where useful.</p><div className="rubric-score-list">{publishedRubric.criteria.map(criterion => <div className="rubric-score-row" key={criterion.id}><div className="rubric-criterion-copy"><span className="mono weight-label">{criterion.weight}%</span><strong>{criterion.label}</strong><p>{criterion.description}</p></div><label className="score-select-label"><span>Score</span><select aria-label={`${criterion.label} score`} value={scores[criterion.id] ?? ""} onChange={event => {
            const raw = event.target.value;
            if (!pinnedRubricVersion) setPinnedRubricVersion(publishedRubric.version);
            setScores(current => {
              if (raw === "") {
                const next = { ...current };
                delete next[criterion.id];
                return next;
              }
              return { ...current, [criterion.id]: Number(raw) };
            });
          }} disabled={!canReview}><option value="">—</option>{[0, 1, 2, 3, 4, 5].map(score => <option key={score} value={score}>{score} / 5</option>)}</select></label><label className="criterion-note"><span className="sr-only">Notes for {criterion.label}</span><input value={criterionNotes[criterion.id] ?? ""} onChange={event => { if (!pinnedRubricVersion) setPinnedRubricVersion(publishedRubric.version); setCriterionNotes(current => ({ ...current, [criterion.id]: event.target.value })); }} placeholder="Evidence note (optional)" maxLength={2000} disabled={!canReview} /></label></div>)}</div><label className="field-label" htmlFor="evaluation-notes">Overall evaluator notes</label><textarea id="evaluation-notes" value={evaluationNotes} onChange={event => setEvaluationNotes(event.target.value)} rows={3} maxLength={5000} placeholder="Summarize the evidence and trade-offs" disabled={!canReview} /><div className="wizard-actions"><span className="weighted-preview">{weightedPreview !== null ? `Weighted result · ${weightedPreview} / 5` : "Score all criteria to calculate the weighted result"}</span><button className="button button-primary" type="button" onClick={() => void saveEvaluation()} disabled={!canReview || !scoresComplete || rubricDrifted || evaluationMutation.isPending}>{evaluationMutation.isPending ? "Saving…" : "Save evaluation"}<Save size={14} /></button></div></> : <div className="terms-unavailable"><Circle size={17} /><div><strong>No published rubric is available.</strong><p>An owner must publish a rubric before reviewers can score a submission.</p><button className="text-link" type="button" onClick={() => navigate("/admin/evaluations")}>Open rubric workspace <ArrowUpRight size={13} /></button></div></div>}{evaluations.length > 0 && <div className="prior-evaluations"><p className="eyebrow mono">PREVIOUS EVALUATIONS</p>{evaluations.map(({ result, evaluatorName }) => <div key={result.id}><span>{evaluatorName || "Ovanite reviewer"} · {result.rubricVersion}</span><strong>{result.overallScore} / 5</strong></div>)}</div>}</section>}

          <section className="detail-panel"><div className="panel-heading"><div><p className="eyebrow mono">DECISION HISTORY</p><h2>Evaluator decisions</h2></div><span className="mono panel-count">{decisions.length} ENTRIES</span></div>{decisions.length ? <div className="decision-list">{decisions.map(({ result, decisionMakerName }) => <div className="decision-row" key={result.id}><span className={`status-pill status-${result.decision}`}>{statusLabel(result.decision)}</span><span>{decisionMakerName || "Reviewer"}</span><span>{dateLabel(result.decidedAt)}</span>{result.note && <p>{result.note}</p>}</div>)}</div> : <p className="empty-inline">No decision has been recorded. Decisions require a submitted rubric evaluation.</p>}</section>
        </div>

        <aside className="review-aside">
          <section className="detail-side-panel"><p className="eyebrow mono">PARTICIPANT / PRIVATE DATA</p><h3>{query.data.userName || submission.participantName || "Participant"}</h3>{mailtoHref ? <a className="participant-email" href={mailtoHref}>{participantEmail}</a> : <span className="participant-email">Email unavailable</span>}<div className="fact-line"><span>Country</span><strong>{submission.country || "—"}</strong></div><div className="fact-line"><span>Profile / portfolio</span><strong>{safeProfileUrl ? <a className="text-link" href={safeProfileUrl} target="_blank" rel="noopener noreferrer">Open <ExternalLink size={12} /></a> : "—"}</strong></div><div className="fact-line"><span>Immutable ID</span><strong className="mono">{submission.id}</strong></div></section>
          <section className="detail-side-panel"><p className="eyebrow mono">WORKFLOW ACTIONS</p><p className="section-copy compact-copy">Every status change creates a dated audit event. The server rejects skipped and reversed transitions.</p>{!canReview && <div className="readonly-note"><LockKeyhole size={14} /> Viewer role · read-only</div>}{canReview && <div className="action-stack">
            {submission.status === "terms_accepted" && <button className="button button-primary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("validation")}>Start validation <ArrowUpRight size={14} /></button>}
            {submission.status === "validation" && latestValidation?.outcome === "pass" && <button className="button button-primary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("evaluation")}>Move to evaluation <ArrowUpRight size={14} /></button>}
            {submission.status === "evaluation" && evaluated && <><label className="field-label" htmlFor="decision-note">Decision note</label><textarea id="decision-note" rows={3} maxLength={5000} value={decisionNote} onChange={event => setDecisionNote(event.target.value)} placeholder="Optional rationale" /><button className="button button-primary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("eligible")}>Mark eligible</button><button className="button button-secondary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("not_eligible")}>Mark not eligible</button></>}
            {submission.status === "eligible" && <><label className="field-label" htmlFor="decision-note-eligible">Selection note</label><textarea id="decision-note-eligible" rows={2} maxLength={5000} value={decisionNote} onChange={event => setDecisionNote(event.target.value)} placeholder="Optional rationale" /><button className="button button-primary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("selected")}>Select project</button><button className="button button-secondary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("rejected")}>Record rejection</button></>}
            {submission.status === "not_eligible" && <><label className="field-label" htmlFor="decision-note-ineligible">Decision note</label><textarea id="decision-note-ineligible" rows={2} maxLength={5000} value={decisionNote} onChange={event => setDecisionNote(event.target.value)} placeholder="Optional rationale" /><button className="button button-secondary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("rejected")}>Record rejection</button></>}
            {isOwner && ["selected", "rejected", "withdrawn"].includes(submission.status) && <button className="button button-secondary" type="button" disabled={advanceMutation.isPending} onClick={() => void advance("archived")}>Archive record</button>}
            {!activeActions && !["selected", "rejected", "withdrawn"].includes(submission.status) && <span className="empty-inline">No workflow action is available in this state.</span>}
          </div>}</section>
          <section className="detail-side-panel"><p className="eyebrow mono">AUDIT TRAIL</p><div className="audit-timeline">{[...events].reverse().map(({ event, actorName }) => <div className="audit-event" key={event.id}><span className="audit-mark" /><div><strong>{statusLabel(event.eventType)}</strong><small>{actorName || event.actorRole} · {dateLabel(event.createdAt)}</small>{event.toStatus && <small>{statusLabel(event.fromStatus || "created")} → {statusLabel(event.toStatus)}</small>}</div></div>)}{!events.length && <p className="empty-inline">No events recorded.</p>}</div></section>
        </aside>
      </div>
      <section className="detail-panel automated-assessment-panel">
        <div className="panel-heading">
          <div><p className="eyebrow mono">AUTOMATED / STATIC ANALYSIS</p><h2>Repository assessment runs</h2></div>
          <span className="mono panel-count">{assessmentRunsQuery.data?.length ?? "—"} RUNS</span>
        </div>
        <p className="section-copy">
          This static stage pins a public GitHub repository to an immutable commit, scans dependency vulnerabilities, secret patterns, configuration issues, and supported package licenses, and generates a CycloneDX SBOM. It does not execute candidate code, build the SaaS, or prove enterprise readiness.
        </p>
        {canReview && assessmentRunsQuery.data?.some(run => run.stale) && (
          <div className="wizard-actions">
            <span className="field-hint">A run has exceeded its callback window. Recovery marks it failed so a new scan can be requested.</span>
            <button className="button button-secondary" type="button"
              disabled={reconcileAssessmentMutation.isPending}
              onClick={() => void recoverStaleAssessments()}>
              {reconcileAssessmentMutation.isPending ? "Recovering…" : "Recover stale runs"}
              <RefreshCw size={14} />
            </button>
          </div>
        )}
        {canReview && ["terms_accepted", "validation", "evaluation"].includes(submission.status) && (
          <div className="wizard-actions">
            <span className="field-hint">{safeRepositoryUrl || "No valid repository URL supplied."}</span>
            <button className="button button-primary" type="button"
              disabled={assessmentMutation.isPending || !hasAssessableRepo}
              onClick={() => void requestAutomatedAssessment()}>
              {assessmentMutation.isPending ? "Queuing scan…" : "Run static assessment"}
              <ShieldCheck size={14} />
            </button>
          </div>
        )}
        {!canReview && <p className="readonly-note"><LockKeyhole size={14} /> Viewer role · read-only.</p>}
        {assessmentRunsQuery.isLoading ? <div className="loading-panel" role="status"><span className="loading-line" />Loading assessment runs…</div>
          : assessmentRunsQuery.error ? <div className="state-panel state-error" role="alert"><strong>Assessment history could not be loaded.</strong><button className="button button-secondary" type="button" onClick={() => void assessmentRunsQuery.refetch()}>Retry</button></div>
          : assessmentRunsQuery.data?.length ? <div className="assessment-run-list">
            {assessmentRunsQuery.data.map(run => {
              const summary = run.report?.summary;
              const gateLabel = summary?.gateStatus ?? (run.status === "failed" ? "not assessed" : run.status);
              const safeWorkflowUrl = safeHttpUrl(run.workflowUrl);
              return <details className="validation-history-record" key={run.id}>
                <summary className="assessment-run-summary">
                  <span><strong>{run.sourceRepository}</strong><small>{run.status.replaceAll("_", " ")}{run.stale ? " · stale" : ""} · {dateLabel(run.createdAt)}</small></span>
                  <span className="mono evaluation-version">{run.sourceSha.slice(0, 12)}</span>
                  <strong className="assessment-gate-label">{gateLabel}</strong>
                </summary>
                <div className="review-meta-grid">
                  <div><span>Pinned commit</span><strong className="mono">{run.sourceSha}</strong></div>
                  <div><span>Pipeline version</span><strong className="mono">{run.pipelineVersion}</strong></div>
                  <div><span>Critical / high</span><strong>{summary ? `${summary.critical} / ${summary.high}` : "—"}</strong></div>
                  <div><span>Findings</span><strong>{summary?.totalFindings ?? "Not available"}</strong></div>
                  <div><span>Secrets</span><strong>{summary?.secrets ?? "—"}</strong></div>
                  <div><span>Configuration findings</span><strong>{summary?.misconfigurations ?? "—"}</strong></div>
                  <div><span>License findings</span><strong>{summary?.licenses ?? "—"}</strong></div>
                  <div><span>SBOM components</span><strong>{run.report?.sbom.componentCount ?? "—"}</strong></div>
                </div>
                {safeWorkflowUrl && <p className="field-hint"><a className="text-link" href={safeWorkflowUrl} target="_blank" rel="noopener noreferrer">Open workflow run <ExternalLink size={12} /></a></p>}
                {run.errorCode && <p className="validation-record-notes"><strong>Execution status</strong>{run.errorCode.replaceAll("_", " ")}</p>}
                {run.stale && run.staleReason && <p className="validation-record-notes"><strong>Stale run</strong>{run.staleReason.replaceAll("_", " ")}. Recovery marks this run failed; cancel the GitHub workflow first if it is still active.</p>}
                {canReview && ["queued", "dispatched", "running"].includes(run.status) && <div className="wizard-actions">
                  <span className="field-hint">Cancel the workflow run in GitHub if it is still active before marking it cancelled here.</span>
                  <button className="button button-secondary" type="button" disabled={cancelAssessmentMutation.isPending} onClick={() => void cancelAssessmentRun(run.id)}>
                    {cancelAssessmentMutation.isPending ? "Cancelling…" : "Mark run cancelled"}
                  </button>
                </div>}
                {run.report && <>
                  <p className="field-hint">CycloneDX SBOM · SHA-256 <span className="mono">{run.report.sbom.sha256}</span>. Download the retained <code>candidate.sbom.cdx.json</code> from the workflow artifacts. Machine findings are evidence for review, not a hiring decision. {summary?.truncated ? "The displayed finding list is capped; the summary counts include all scanner findings." : ""}</p>
                  {run.report.findings.length ? <div className="assessment-findings">
                    {run.report.findings.map((finding, index) => {
                      const safeRefUrl = safeHttpUrl(finding.referenceUrl);
                      return <article className="audit-event" key={`${finding.tool}-${finding.ruleId}-${finding.path}-${index}`}>
                        <span className="audit-mark" />
                        <div>
                          <strong>{finding.severity} · {finding.title || finding.ruleId}</strong>
                          <small>{finding.type} · {finding.path}{finding.line ? `:${finding.line}` : ""}</small>
                          {finding.packageName && <small>{finding.packageName} · {finding.installedVersion || "version unknown"}{finding.fixedVersion ? ` → ${finding.fixedVersion}` : ""}</small>}
                          {finding.message && <p>{finding.message}</p>}
                          {safeRefUrl && <small><a href={safeRefUrl} target="_blank" rel="noopener noreferrer">Advisory / rule reference <ExternalLink size={11} /></a></small>}
                        </div>
                      </article>;
                    })}
                  </div> : <p className="empty-inline">No findings were returned by this scan. This does not prove absence of vulnerabilities.</p>}
                </>}
              </details>;
            })}
          </div> : <p className="empty-inline">No automated assessment runs yet. Manual validation remains available. A run can start only after the portal's GitHub dispatch and callback configuration is provisioned.</p>}
        <p className="field-hint">Safety boundary: repository source is scanned as data on an ephemeral runner; build scripts, package hooks, tests, and applications are not executed by this workflow.</p>
      </section>
      <section className="detail-panel validation-history-panel"><div className="panel-heading"><div><p className="eyebrow mono">VALIDATION RECORDS</p><h2>Recorded checks</h2></div><span className="mono panel-count">{validations.length} ENTRIES</span></div>{validations.length ? <div className="validation-history-list">{validations.map(({ result, evaluatorName, evaluatorRole }) => <article className="validation-history-record" key={result.id}><div className="validation-history-heading"><span className={`status-pill ${result.outcome === "pass" ? "status-selected" : "status-rejected"}`}>{result.outcome}</span><span>{evaluatorName || "Ovanite reviewer"} · {evaluatorRole}</span><time>{dateLabel(result.createdAt)}</time></div><div className="staff-declarations">{Object.entries(result.checks).map(([key, passed]) => <div key={key}><span className={passed ? "check-dot checked" : "check-dot"}>{passed ? <Check size={11} /> : <Circle size={11} />}</span><span>{validationChecks.find(item => item.id === key)?.label ?? key}</span><strong>{passed ? "Pass" : "Follow up"}</strong></div>)}</div>{result.notes && <p className="validation-record-notes"><strong>Reviewer notes</strong>{result.notes}</p>}</article>)}</div> : <p className="empty-inline">No validation result has been recorded.</p>}</section>
      <section className="detail-panel evaluation-history-panel"><div className="panel-heading"><div><p className="eyebrow mono">EVALUATION RECORDS</p><h2>Criterion-level results</h2></div><span className="mono panel-count">{evaluations.length} ENTRIES</span></div>{evaluations.length ? <div className="evaluation-history-list">{evaluations.map(({ result, evaluatorName, evaluatorRole }, index) => { const rubric = rubricQuery.data?.versions.find(item => item.version === result.rubricVersion); const criteria = rubric?.criteria ?? Object.keys(result.scores).map(id => ({ id, label: id, description: "", weight: 0 })); return <details className="evaluation-history-record" key={result.id} open={index === 0}><summary><span><strong>{evaluatorName || "Ovanite reviewer"}</strong><small>{evaluatorRole} · {dateLabel(result.createdAt)}</small></span><span className="mono evaluation-version">{result.rubricVersion}</span><strong className="evaluation-overall-score">{result.overallScore} / 5</strong></summary><div className="evaluation-result-grid">{criteria.map(criterion => <div key={criterion.id}><span>{criterion.label}<small>{criterion.weight ? ` · ${criterion.weight}%` : ""}</small></span><strong>{result.scores[criterion.id] ?? "—"} / 5</strong>{result.criterionNotes[criterion.id] && <p>{result.criterionNotes[criterion.id]}</p>}</div>)}</div>{result.notes && <p className="evaluation-overall-notes"><strong>Overall evaluator notes</strong>{result.notes}</p>}</details>; })}</div> : <p className="empty-inline">No evaluation has been submitted. Criterion scores and notes will appear here once recorded.</p>}</section>
    </div>
  );
}
