/**
 * Stale-run recovery policy for automated static assessments.
 *
 * GitHub calls the portal back while a workflow runs. If GitHub cancels the
 * workflow, the runner loses network access, or the callback is rejected, the
 * stored run stays in an active state forever and blocks new requests for the
 * same submission. These thresholds are deliberately longer than the
 * candidate-static-assessment workflow's job timeout (15 minutes), so an
 * in-flight run is never recovered while a worker could still be active.
 */

export type AssessmentRunStatus =
  | "queued"
  | "dispatched"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type AssessmentRunLifecycle = {
  status: string;
  createdAt: Date;
  updatedAt?: Date | null;
  startedAt?: Date | null;
};

export type StaleAssessmentRunReason =
  | "queue_not_dispatched"
  | "dispatch_unconfirmed"
  | "callback_lost";

export const STALE_RUN_THRESHOLDS_MS = {
  queued: 10 * 60 * 1000,
  dispatched: 30 * 60 * 1000,
  running: 2 * 60 * 60 * 1000,
} as const;

export const ACTIVE_ASSESSMENT_RUN_STATUSES = ["queued", "dispatched", "running"] as const;

export const OPERATOR_CANCELLED_ERROR_CODE = "operator_cancelled";
export const MAX_ERROR_CODE_LENGTH = 80;

export function isActiveAssessmentRun(status: string): boolean {
  return (ACTIVE_ASSESSMENT_RUN_STATUSES as readonly string[]).includes(status);
}

function validTime(value: Date | null | undefined): number | null {
  if (!value) return null;
  const time = value.getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * Return the reason an active run is stale, or null while it is still within
 * its allowed window (or is already terminal).
 */
export function staleAssessmentRunReason(
  run: AssessmentRunLifecycle,
  now: Date = new Date(),
): StaleAssessmentRunReason | null {
  if (!isActiveAssessmentRun(run.status)) return null;
  const nowMs = validTime(now);
  if (nowMs === null) return null;

  if (run.status === "running") {
    const started = validTime(run.startedAt) ?? validTime(run.updatedAt) ?? validTime(run.createdAt);
    if (started === null) return null;
    return nowMs - started > STALE_RUN_THRESHOLDS_MS.running ? "callback_lost" : null;
  }

  const lastActivity = validTime(run.updatedAt) ?? validTime(run.createdAt);
  if (lastActivity === null) return null;

  if (run.status === "queued") {
    return nowMs - lastActivity > STALE_RUN_THRESHOLDS_MS.queued ? "queue_not_dispatched" : null;
  }

  return nowMs - lastActivity > STALE_RUN_THRESHOLDS_MS.dispatched ? "dispatch_unconfirmed" : null;
}

export function describeStaleRunReason(reason: StaleAssessmentRunReason): string {
  switch (reason) {
    case "queue_not_dispatched":
      return "The run stayed queued long after the request was stored; no workflow start was confirmed.";
    case "dispatch_unconfirmed":
      return "The workflow dispatch was accepted but no worker callback arrived within the allowed window.";
    case "callback_lost":
      return "The workflow reported running, then no terminal callback arrived within the allowed window. The GitHub workflow may have been cancelled or lost.";
  }
}
