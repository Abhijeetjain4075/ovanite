import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ENV } from "../_core/env";
import { describeOperationalFailure } from "../_core/redact";
import { getDb } from "../db";
import { automatedAssessmentRuns } from "../../drizzle/schema";
import { appendAuditEvent, lockAuditChainState } from "./auditChain";
import { isValidGitHubFullName } from "./validation";

const MIN_CALLBACK_SECRET_BYTES = 32;
const MIN_CALLBACK_TIMESTAMP_MS = Date.UTC(2020, 0, 1);
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_REPORT_BYTES = 450_000;

const UNSAFE_TEXT_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

function cleanFindingText(max: number) {
  return z.string().transform(value =>
    value.replace(UNSAFE_TEXT_RE, "").trim().slice(0, max),
  );
}

function isSafeReferenceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    return url.protocol === "https:" && !url.username && !url.password &&
      (url.port === "" || url.port === "443") &&
      Boolean(host) && !host.endsWith(".") &&
      host !== "localhost" && !host.endsWith(".localhost") &&
      !host.endsWith(".local") && !host.endsWith(".internal") &&
      !host.endsWith(".home.arpa") && host !== "home.arpa" &&
      isIP(bare) === 0;
  } catch {
    return false;
  }
}

const countSchema = z.number().int().min(0).max(1000000000);
const findingSchema = z.object({
  tool: cleanFindingText(40).refine(value => value.length >= 1, "Finding tool is required."),
  type: z.enum(["vulnerability", "secret", "misconfiguration", "license", "other"]),
  severity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"]),
  ruleId: cleanFindingText(200),
  title: cleanFindingText(500),
  message: cleanFindingText(1500),
  path: cleanFindingText(1024),
  line: z.number().int().min(1).max(100000000).optional(),
  packageName: cleanFindingText(200).optional(),
  installedVersion: cleanFindingText(100).optional(),
  fixedVersion: cleanFindingText(100).optional(),
  referenceUrl: z.string().optional().transform(value => {
    if (typeof value !== "string") return undefined;
    const cleaned = value.replace(UNSAFE_TEXT_RE, "").trim();
    if (!cleaned || cleaned.length > 2048) return undefined;
    return isSafeReferenceUrl(cleaned) ? cleaned : undefined;
  }),
}).strict();

const reportSchema = z.object({
  sbom: z.object({
    format: z.literal("CycloneDX"),
    componentCount: countSchema,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    fileName: z.literal("candidate.sbom.cdx.json"),
  }).strict(),
  summary: z.object({
    totalFindings: countSchema,
    critical: countSchema,
    high: countSchema,
    medium: countSchema,
    low: countSchema,
    unknown: countSchema,
    vulnerabilities: countSchema,
    secrets: countSchema,
    misconfigurations: countSchema,
    licenses: countSchema,
    gateStatus: z.enum(["blocked", "review", "passed"]),
    truncated: z.boolean(),
  }).strict(),
  findings: z.array(findingSchema).max(200),
}).strict().superRefine((report, ctx) => {
  const { summary, findings } = report;
  const categoryTotal = summary.vulnerabilities + summary.secrets + summary.misconfigurations + summary.licenses;
  if (summary.totalFindings !== categoryTotal) {
    ctx.addIssue({ code: "custom", path: ["summary", "totalFindings"], message: "Finding total must match category counts." });
  }
  const severityTotal = summary.critical + summary.high + summary.medium + summary.low + summary.unknown;
  if (summary.totalFindings !== severityTotal) {
    ctx.addIssue({ code: "custom", path: ["summary"], message: "Severity counts must add up to the total." });
  }
  if (findings.length > summary.totalFindings) {
    ctx.addIssue({ code: "custom", path: ["findings"], message: "Visible findings cannot exceed the summary total." });
  }
  if (!summary.truncated && findings.length !== summary.totalFindings) {
    ctx.addIssue({ code: "custom", path: ["findings"], message: "Untruncated reports must include every finding." });
  }

  const severities = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
  const types = { vulnerability: 0, secret: 0, misconfiguration: 0, license: 0, other: 0 };
  for (const finding of findings) {
    severities[finding.severity] += 1;
    types[finding.type] += 1;
  }
  if (types.other > 0) {
    ctx.addIssue({ code: "custom", path: ["findings"], message: "Finding type 'other' has no matching summary bucket." });
  }
  if (!summary.truncated) {
    if (
      severities.CRITICAL !== summary.critical ||
      severities.HIGH !== summary.high ||
      severities.MEDIUM !== summary.medium ||
      severities.LOW !== summary.low ||
      severities.UNKNOWN !== summary.unknown
    ) {
      ctx.addIssue({ code: "custom", path: ["findings"], message: "Finding severities must match summary counts." });
    }
    if (
      types.vulnerability !== summary.vulnerabilities ||
      types.secret !== summary.secrets ||
      types.misconfiguration !== summary.misconfigurations ||
      types.license !== summary.licenses
    ) {
      ctx.addIssue({ code: "custom", path: ["findings"], message: "Finding categories must match summary counts." });
    }
  } else {
    if (
      severities.CRITICAL > summary.critical ||
      severities.HIGH > summary.high ||
      severities.MEDIUM > summary.medium ||
      severities.LOW > summary.low ||
      severities.UNKNOWN > summary.unknown ||
      types.vulnerability > summary.vulnerabilities ||
      types.secret > summary.secrets ||
      types.misconfiguration > summary.misconfigurations ||
      types.license > summary.licenses
    ) {
      ctx.addIssue({ code: "custom", path: ["findings"], message: "Visible findings cannot exceed summary counts." });
    }
  }

  const expectedGate = summary.critical + summary.high > 0 || summary.secrets > 0
    ? "blocked"
    : summary.medium + summary.low + summary.unknown > 0 || summary.misconfigurations > 0
      ? "review"
      : "passed";
  if (summary.gateStatus !== expectedGate) {
    ctx.addIssue({ code: "custom", path: ["summary", "gateStatus"], message: "Gate status is inconsistent with reported findings." });
  }
});

function isBoundedTimestamp(iso: string): boolean {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) &&
    parsed >= MIN_CALLBACK_TIMESTAMP_MS &&
    parsed <= Date.now() + MAX_FUTURE_SKEW_MS;
}

export const assessmentCallbackSchema = z.object({
  assessmentRunId: z.string().uuid(),
  sourceRepository: z.string().trim().refine(isValidGitHubFullName, "Invalid GitHub repository identifier."),
  sourceSha: z.string().regex(/^[a-f0-9]{40}$/i),
  status: z.enum(["running", "completed", "failed"]),
  workflowRunId: z.string().regex(/^\d{1,32}$/),
  workflowUrl: z.string().url().max(2048).refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === "github.com" && !url.username && !url.password &&
        !url.port && !url.search && !url.hash &&
        /^\/Abhijeetjain4075\/ovanite\/actions\/runs\/\d+$/.test(url.pathname);
    } catch {
      return false;
    }
  }),
  startedAt: z.string().datetime().refine(isBoundedTimestamp, "Start timestamp is out of bounds.").optional(),
  finishedAt: z.string().datetime().refine(isBoundedTimestamp, "Finish timestamp is out of bounds.").optional(),
  errorCode: z.enum(["source_checkout_failed", "scan_failed", "worker_failed"]).nullable().optional(),
  report: reportSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.status === "completed" && !value.report) {
    ctx.addIssue({ code: "custom", path: ["report"], message: "Completed assessments require a report." });
  }
  if (value.status === "failed" && !value.errorCode) {
    ctx.addIssue({ code: "custom", path: ["errorCode"], message: "Failed assessments require a safe error code." });
  }
  if (value.status === "running" && !value.startedAt) {
    ctx.addIssue({ code: "custom", path: ["startedAt"], message: "Running assessments require a start time." });
  }
  if (value.status !== "running" && !value.finishedAt) {
    ctx.addIssue({ code: "custom", path: ["finishedAt"], message: "Terminal assessments require a finish time." });
  }
  if (value.status === "running" && (value.finishedAt || value.errorCode || value.report)) {
    ctx.addIssue({ code: "custom", path: ["status"], message: "A running callback cannot contain terminal output." });
  }
  if (value.status === "failed" && value.report) {
    ctx.addIssue({ code: "custom", path: ["report"], message: "A failed callback cannot include a completed report." });
  }
  if (value.status === "completed" && value.errorCode) {
    ctx.addIssue({ code: "custom", path: ["errorCode"], message: "A completed callback cannot contain a failure code." });
  }
  if (value.startedAt && value.finishedAt && Date.parse(value.finishedAt) < Date.parse(value.startedAt)) {
    ctx.addIssue({ code: "custom", path: ["finishedAt"], message: "Finish time cannot precede start time." });
  }
  let workflowRunIdInUrl: string | undefined;
  try {
    workflowRunIdInUrl = new URL(value.workflowUrl).pathname.match(/\/actions\/runs\/(\d+)$/)?.[1];
  } catch {
    workflowRunIdInUrl = undefined;
  }
  if (workflowRunIdInUrl !== value.workflowRunId) {
    ctx.addIssue({ code: "custom", path: ["workflowUrl"], message: "Workflow URL and workflow run ID must match." });
  }
});

export type AssessmentCallbackTransitionDecision =
  | "update"
  | "already_running"
  | "already_terminal"
  | "workflow_mismatch"
  | "terminal_conflict"
  | "invalid_transition";

/** Decide a monotonic callback transition; the callback handler and tests share this policy. */
export function decideAssessmentCallbackTransition(
  currentStatus: string,
  currentWorkflowRunId: string | null,
  incomingStatus: "running" | "completed" | "failed",
  incomingWorkflowRunId: string,
): AssessmentCallbackTransitionDecision {
  if (currentWorkflowRunId && currentWorkflowRunId !== incomingWorkflowRunId) return "workflow_mismatch";

  if (currentStatus === "completed" || currentStatus === "failed" || currentStatus === "cancelled") {
    return currentStatus === incomingStatus && currentWorkflowRunId === incomingWorkflowRunId
      ? "already_terminal"
      : "terminal_conflict";
  }

  if (incomingStatus === "running") {
    if (currentStatus === "running" && currentWorkflowRunId === incomingWorkflowRunId) return "already_running";
    return currentStatus === "queued" || currentStatus === "dispatched" ? "update" : "invalid_transition";
  }

  if (incomingStatus === "failed" && (currentStatus === "queued" || currentStatus === "dispatched")) {
    // Allows an authenticated worker to persist a safe infrastructure-failure callback
    // when its initial "running" callback could not be recorded.
    return "update";
  }
  return currentStatus === "running" ? "update" : "invalid_transition";
}

function hasValidBearer(req: Request, expectedSecret: string): boolean {
  const header = req.header("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match || !expectedSecret) return false;
  const receivedDigest = createHash("sha256").update(match[1].trim(), "utf8").digest();
  const expectedDigest = createHash("sha256").update(expectedSecret, "utf8").digest();
  return timingSafeEqual(receivedDigest, expectedDigest);
}

/** Verify Bearer secret before running express.json so unauthenticated traffic cannot force body parsing. */
export function verifyAssessmentCallbackAuth(req: Request, res: Response): boolean {
  res.setHeader("Cache-Control", "no-store");
  const configuredSecret = ENV.assessmentCallbackSecret.trim();
  if (!configuredSecret || Buffer.byteLength(configuredSecret, "utf8") < MIN_CALLBACK_SECRET_BYTES) {
    res.status(503).json({ error: "Assessment callback is not configured." });
    return false;
  }
  if (!hasValidBearer(req, configuredSecret)) {
    res.status(401).json({ error: "Unauthorized." });
    return false;
  }
  return true;
}

export async function assessmentCallbackHandler(req: Request, res: Response): Promise<void> {
  if (!verifyAssessmentCallbackAuth(req, res)) return;

  const parsed = assessmentCallbackSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid assessment callback payload." });
    return;
  }
  const callback = parsed.data;
  if (callback.report && Buffer.byteLength(JSON.stringify(callback.report), "utf8") > MAX_REPORT_BYTES) {
    res.status(413).json({ error: "Assessment report exceeds the 450 KB allowed size." });
    return;
  }

  const db = await getDb();
  if (!db) {
    res.status(503).json({ error: "Assessment database is unavailable." });
    return;
  }

  try {
    const result = await db.transaction(async tx => {
      await lockAuditChainState(tx);
      const [run] = await tx.select().from(automatedAssessmentRuns)
        .where(eq(automatedAssessmentRuns.id, callback.assessmentRunId))
        .limit(1).for("update");
      if (!run) return "not_found" as const;
      if (run.sourceRepository !== callback.sourceRepository) return "repository_mismatch" as const;
      if (run.sourceSha.toLowerCase() !== callback.sourceSha.toLowerCase()) return "revision_mismatch" as const;
      const transition = decideAssessmentCallbackTransition(
        run.status, run.workflowRunId, callback.status, callback.workflowRunId,
      );
      if (transition === "already_terminal") {
        if (callback.status === "completed" && run.report?.sbom.sha256 !== callback.report?.sbom.sha256) {
          return "terminal_conflict" as const;
        }
        if (callback.status === "failed" && run.errorCode !== (callback.errorCode ?? "worker_failed")) {
          return "terminal_conflict" as const;
        }
        return transition;
      }
      if (transition !== "update") return transition;
      if (callback.status !== "running" && callback.finishedAt && run.startedAt &&
          Date.parse(callback.finishedAt) < run.startedAt.getTime()) {
        return "invalid_transition" as const;
      }

      const now = new Date();
      const startedAt = callback.startedAt ? new Date(callback.startedAt) : now;
      const finishedAt = callback.finishedAt ? new Date(callback.finishedAt) : (callback.status === "running" ? null : now);
      await tx.update(automatedAssessmentRuns).set({
        status: callback.status,
        workflowRunId: callback.workflowRunId,
        workflowUrl: callback.workflowUrl,
        startedAt: run.startedAt ?? (callback.startedAt ? startedAt : callback.status === "running" ? now : null),
        finishedAt,
        report: callback.report ?? run.report,
        errorCode: callback.status === "failed" ? callback.errorCode ?? "worker_failed" : null,
        updatedAt: now,
      }).where(and(
        eq(automatedAssessmentRuns.id, callback.assessmentRunId),
        eq(automatedAssessmentRuns.sourceSha, run.sourceSha),
      ));

      await appendAuditEvent(tx, {
        submissionId: run.submissionId,
        actorId: null,
        actorRole: "automation",
        eventType: `automated_assessment_${callback.status}`,
        fromStatus: null,
        toStatus: null,
        details: {
          assessmentRunId: run.id,
          sourceSha: run.sourceSha,
          workflowRunId: callback.workflowRunId,
          errorCode: callback.errorCode ?? null,
          gateStatus: callback.report?.summary.gateStatus ?? null,
          totalFindings: callback.report?.summary.totalFindings ?? null,
        },
      });
      return "updated" as const;
    });

    if (result === "not_found") {
      res.status(404).json({ error: "Assessment run not found." });
      return;
    }
    if (result === "repository_mismatch") {
      res.status(409).json({ error: "Assessment repository does not match the queued submission." });
      return;
    }
    if (result === "revision_mismatch") {
      res.status(409).json({ error: "Assessment revision does not match the queued commit." });
      return;
    }
    if (result === "terminal_conflict" || result === "workflow_mismatch" || result === "invalid_transition") {
      console.warn(`[AssessmentCallback] Conflict rejected (${result}).`);
      res.status(409).json({ error: "Assessment callback conflicts with the stored run state." });
      return;
    }
    // Duplicate running or terminal callbacks from the same workflow are safe no-ops.
    res.status(204).end();
  } catch (error) {
    // Avoid leaking database details, report contents, or submitted project information.
    console.error(describeOperationalFailure("assessment_callback", error));
    res.status(500).json({ error: "Assessment callback could not be recorded." });
  }
}
