import { describe, expect, it } from "vitest";
import {
  ACTIVE_ASSESSMENT_RUN_STATUSES,
  OPERATOR_CANCELLED_ERROR_CODE,
  STALE_RUN_THRESHOLDS_MS,
  describeStaleRunReason,
  isActiveAssessmentRun,
  staleAssessmentRunReason,
} from "./assessmentRecovery";

const now = new Date("2026-12-22T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60 * 1000);

describe("stale assessment run recovery policy", () => {
  it("keeps workflow thresholds above the 15 minute job timeout", () => {
    expect(STALE_RUN_THRESHOLDS_MS.queued).toBeGreaterThanOrEqual(5 * 60 * 1000);
    expect(STALE_RUN_THRESHOLDS_MS.dispatched).toBeGreaterThan(15 * 60 * 1000);
    expect(STALE_RUN_THRESHOLDS_MS.running).toBeGreaterThan(15 * 60 * 1000);
    for (const code of [OPERATOR_CANCELLED_ERROR_CODE, "queue_not_dispatched", "dispatch_unconfirmed", "callback_lost"]) {
      expect(code.length).toBeLessThanOrEqual(80);
    }
  });

  it("recognises only active states as recoverable", () => {
    for (const status of ACTIVE_ASSESSMENT_RUN_STATUSES) expect(isActiveAssessmentRun(status)).toBe(true);
    for (const status of ["completed", "failed", "cancelled", "unknown"]) expect(isActiveAssessmentRun(status)).toBe(false);
    expect(staleAssessmentRunReason({ status: "completed", createdAt: minutesAgo(500) }, now)).toBeNull();
    expect(staleAssessmentRunReason({ status: "failed", createdAt: minutesAgo(500) }, now)).toBeNull();
    expect(staleAssessmentRunReason({ status: "cancelled", createdAt: minutesAgo(500) }, now)).toBeNull();
  });

  it("marks queued runs stale only after the queue window", () => {
    expect(staleAssessmentRunReason({ status: "queued", createdAt: minutesAgo(5), updatedAt: minutesAgo(5) }, now)).toBeNull();
    expect(staleAssessmentRunReason({ status: "queued", createdAt: minutesAgo(11), updatedAt: minutesAgo(11) }, now)).toBe("queue_not_dispatched");
  });

  it("marks dispatched runs stale after the dispatch window", () => {
    expect(staleAssessmentRunReason({ status: "dispatched", createdAt: minutesAgo(20), updatedAt: minutesAgo(16) }, now)).toBeNull();
    expect(staleAssessmentRunReason({ status: "dispatched", createdAt: minutesAgo(40), updatedAt: minutesAgo(31) }, now)).toBe("dispatch_unconfirmed");
  });

  it("marks running runs stale after the callback window, measured from start", () => {
    expect(staleAssessmentRunReason({
      status: "running", createdAt: minutesAgo(30), startedAt: minutesAgo(29), updatedAt: minutesAgo(1),
    }, now)).toBeNull();
    expect(staleAssessmentRunReason({
      status: "running", createdAt: minutesAgo(180), startedAt: minutesAgo(170), updatedAt: minutesAgo(160),
    }, now)).toBe("callback_lost");
  });

  it("fails safe on invalid dates instead of guessing", () => {
    expect(staleAssessmentRunReason({ status: "running", createdAt: new Date("invalid") }, now)).toBeNull();
    expect(staleAssessmentRunReason({ status: "dispatched", createdAt: minutesAgo(60) }, new Date("invalid"))).toBeNull();
  });

  it("provides an operator-visible explanation for each reason", () => {
    for (const reason of ["queue_not_dispatched", "dispatch_unconfirmed", "callback_lost"] as const) {
      expect(describeStaleRunReason(reason).length).toBeGreaterThan(20);
    }
    expect(OPERATOR_CANCELLED_ERROR_CODE.length).toBeLessThanOrEqual(80);
  });
});
