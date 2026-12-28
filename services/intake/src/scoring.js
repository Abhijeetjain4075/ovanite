/**
 * Deterministic evidence-based scoring engine.
 *
 * Pure functions only: rubric validation, weighted totals, advisory decision
 * bands, independent-reviewer disagreement detection and critical-gate
 * handling. The engine never hires, rejects, approves or issues an offer; it
 * produces evidence for accountable human decisions.
 */
import {
  CRITICAL_GATE_CODES,
  DEFAULT_BANDS,
  DEFAULT_CRITERIA,
  GATE_STATUSES,
  RATING_LABELS,
} from "./recruitment-data.js";

export const SCORING_VERSION = 1;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates a rubric. Weights are positive integers that sum to exactly 100;
 * keys are unique lowercase snake_case; rating scale is fixed 0-5.
 */
export function validateRubric(criteria, bands = DEFAULT_BANDS) {
  const errors = [];
  if (!Array.isArray(criteria) || criteria.length === 0) {
    return { ok: false, errors: ["Rubric needs at least one criterion."] };
  }
  const seen = new Set();
  let sum = 0;
  for (const item of criteria) {
    if (!isPlainObject(item)) {
      errors.push("Each criterion must be an object.");
      continue;
    }
    const key = typeof item.key === "string" ? item.key.trim() : "";
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(key)) {
      errors.push("Criterion keys must be lowercase snake_case.");
    } else if (seen.has(key)) {
      errors.push(`Duplicate criterion key: ${key}`);
    }
    seen.add(key);
    if (typeof item.label !== "string" || item.label.trim().length < 2) {
      errors.push("Each criterion needs a label.");
    }
    if (!Number.isInteger(item.weight) || item.weight <= 0 || item.weight > 100) {
      errors.push("Criterion weight must be a positive integer.");
    } else {
      sum += item.weight;
    }
  }
  if (sum !== 100) errors.push(`Weights must total 100, got ${sum}.`);

  if (!Array.isArray(bands) || bands.length === 0) {
    errors.push("Decision bands are required.");
  } else {
    let previous = Number.POSITIVE_INFINITY;
    for (const band of bands) {
      if (!isPlainObject(band) || typeof band.label !== "string" || !band.label.trim()) {
        errors.push("Each band needs a label.");
        continue;
      }
      if (
        typeof band.min !== "number" ||
        !Number.isFinite(band.min) ||
        band.min < 0 ||
        band.min > 100
      ) {
        errors.push("Band minimum must be between 0 and 100.");
      } else if (band.min >= previous) {
        errors.push("Bands must be ordered from highest minimum to lowest.");
      } else {
        previous = band.min;
      }
    }
    const lowest = bands[bands.length - 1];
    if (lowest && lowest.min !== 0) {
      errors.push("The lowest band must start at 0.");
    }
  }
  return { ok: errors.length === 0, errors };
}

export function normalizeBands(bands) {
  return Array.isArray(bands) && bands.length > 0 ? bands : DEFAULT_BANDS;
}

/** Rating must be an integer 0..5. Returns null when invalid. */
export function parseRating(value) {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 0 || value > 5) return null;
  return value;
}

export function ratingLabel(value) {
  return Object.hasOwn(RATING_LABELS, value) ? RATING_LABELS[value] : "Unknown";
}

/**
 * Weighted score: SUM((rating / 5) * criterion_weight), rounded to 2 decimals
 * with half-up rounding on integer arithmetic so it is stable everywhere.
 */
export function weightedScore(ratings, rubricCriteria) {
  if (!isPlainObject(ratings)) {
    return { ok: false, error: "ratings_missing" };
  }
  let numerator = 0; // hundredths of a point before rounding: (rating * weight * 100) / 5
  for (const criterion of rubricCriteria) {
    const rating = parseRating(ratings[criterion.key]);
    if (rating === null) {
      return { ok: false, error: "invalid_rating", criterion: criterion.key };
    }
    numerator += rating * criterion.weight * 20; // rating/5 * weight * 100
  }
  // numerator is in hundredths; round half-up to two decimals.
  const exactHundredths = numerator; // already exact for integer weights and ratings
  const rounded = Math.round(exactHundredths) / 100;
  return {
    ok: true,
    total: Math.min(100, Math.max(0, rounded)),
    precision: 2,
    scoringVersion: SCORING_VERSION,
  };
}

/** Advisory band only; never a decision. */
export function bandFor(total, bands = DEFAULT_BANDS) {
  const ordered = normalizeBands(bands);
  for (const band of ordered) {
    if (total >= band.min) {
      return {
        label: band.label,
        description: band.description ?? band.label,
        advisoryOnly: true,
      };
    }
  }
  const last = ordered[ordered.length - 1];
  return {
    label: last?.label ?? "below_threshold",
    description: last?.description ?? "Below threshold",
    advisoryOnly: true,
  };
}

/**
 * Validates a submission of criterion ratings and evidence against a rubric.
 * Every criterion must have an integer rating 0..5 and non-empty evidence.
 */
export function validateScorecardInput({ ratings, evidence, criteria }) {
  const errors = [];
  if (!Array.isArray(criteria) || criteria.length === 0) {
    return { ok: false, errors: ["criteria_required"] };
  }
  if (!isPlainObject(ratings)) errors.push("ratings_required");
  if (!isPlainObject(evidence)) errors.push("evidence_required");
  if (errors.length > 0) return { ok: false, errors };

  const expected = new Set(criteria.map((c) => c.key));
  for (const key of Object.keys(ratings)) {
    if (!expected.has(key)) errors.push(`unknown_criterion:${key}`);
  }
  for (const key of Object.keys(evidence)) {
    if (!expected.has(key)) errors.push(`unknown_criterion:${key}`);
  }
  const normalizedRatings = {};
  const normalizedEvidence = {};
  for (const criterion of criteria) {
    const rating = parseRating(ratings[criterion.key]);
    if (rating === null) {
      errors.push(`invalid_rating:${criterion.key}`);
    } else {
      normalizedRatings[criterion.key] = rating;
    }
    const note = typeof evidence[criterion.key] === "string" ? evidence[criterion.key].trim() : "";
    if (note.length < 3) {
      errors.push(`evidence_required:${criterion.key}`);
    } else if (note.length > 4000) {
      errors.push(`evidence_too_long:${criterion.key}`);
    } else {
      normalizedEvidence[criterion.key] = note;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, ratings: normalizedRatings, evidence: normalizedEvidence };
}

export function validateCriticalGate(input) {
  const errors = [];
  const code = typeof input?.code === "string" ? input.code.trim() : "";
  if (!CRITICAL_GATE_CODES.includes(code)) errors.push("invalid_gate_code");
  const finding = typeof input?.finding === "string" ? input.finding.trim() : "";
  if (finding.length < 10 || finding.length > 2000) errors.push("finding_required");
  const evidence = typeof input?.evidence === "string" ? input.evidence.trim() : "";
  if (evidence.length < 3 || evidence.length > 4000) errors.push("evidence_required");
  const verification = typeof input?.verification === "string" ? input.verification.trim() : "";
  if (verification.length > 2000) errors.push("verification_too_long");
  const severity = typeof input?.severity === "string" ? input.severity.trim() : "";
  if (!["low", "medium", "high", "critical"].includes(severity)) errors.push("invalid_severity");
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      finding,
      evidence,
      verification,
      severity,
    },
  };
}

export function validateGateStatus(status) {
  return GATE_STATUSES.includes(status);
}

/**
 * Summarises a run from its active scorecards, gates and rubric.
 *
 * - scorecards: active submitted scorecards [{id, reviewerEmail, total, ratings, evidence}]
 * - gates: latest gate rows [{id, code, status, reviewerEmail, severity}]
 * - rubric: {criteria, bands}
 *
 * Disagreement flags:
 *   - total score difference > 10 points between any two scorecards
 *   - any criterion rating difference >= 2 between any two scorecards
 *   - conflicting gate statuses for the same gate code (confirmed vs cleared/dismissed)
 *   - missing evidence (a scorecard criterion without evidence)
 *   - incomplete reviews (fewer than two distinct scorecards)
 * A confirmed critical gate is never cleared by a higher score; `requiresAdjudication`
 * is true whenever any disagreement flag fires or a confirmed/open gate exists.
 */
export function summarizeRun({ scorecards = [], gates = [], rubric = null } = {}) {
  const criteria = rubric?.criteria ?? DEFAULT_CRITERIA;
  const bands = normalizeBands(rubric?.bands);
  // Deduplicate active scorecards per reviewer, keeping the latest revision.
  const latestByReviewer = new Map();
  for (const card of scorecards) {
    const email = String(card?.reviewerEmail ?? "").trim().toLowerCase();
    const existing = latestByReviewer.get(email);
    const rev = Number(card?.revision ?? 0);
    const existingRev = Number(existing?.revision ?? 0);
    if (!existing || rev >= existingRev) {
      latestByReviewer.set(email, card);
    }
  }
  const uniqueCards = [...latestByReviewer.values()];
  const flags = [];
  const totals = [];
  for (const card of uniqueCards) {
    const total = Number(card.total);
    if (!Number.isFinite(total)) {
      flags.push({
        code: "invalid_score",
        detail: `Scorecard from ${card.reviewerEmail} has a non-finite total.`,
        reviewers: [card.reviewerEmail],
      });
      continue;
    }
    totals.push({
      id: card.id,
      reviewerEmail: card.reviewerEmail,
      total,
    });
  }
  const average =
    totals.length === 0
      ? null
      : Math.round((totals.reduce((sum, item) => sum + item.total, 0) / totals.length) * 100) / 100;

  if (uniqueCards.length < 2) {
    flags.push({
      code: "incomplete_reviews",
      detail: `Only ${uniqueCards.length} independent scorecard(s) submitted; at least two are required.`,
    });
  }
  for (let i = 0; i < uniqueCards.length; i += 1) {
    for (let j = i + 1; j < uniqueCards.length; j += 1) {
      const a = uniqueCards[i];
      const b = uniqueCards[j];
      const totalA = Number(a.total);
      const totalB = Number(b.total);
      if (Number.isFinite(totalA) && Number.isFinite(totalB) && Math.abs(totalA - totalB) > 10) {
        flags.push({
          code: "total_disagreement",
          detail: `Totals ${a.total} and ${b.total} differ by more than 10 points.`,
          reviewers: [a.reviewerEmail, b.reviewerEmail],
        });
      }
      for (const criterion of criteria) {
        const ra = a.ratings?.[criterion.key];
        const rb = b.ratings?.[criterion.key];
        if (
          typeof ra === "number" &&
          typeof rb === "number" &&
          Math.abs(ra - rb) >= 2
        ) {
          flags.push({
            code: "criterion_disagreement",
            criterion: criterion.key,
            detail: `Rating for ${criterion.label} differs by at least two levels (${ra} vs ${rb}).`,
            reviewers: [a.reviewerEmail, b.reviewerEmail],
          });
        }
      }
    }
    for (const criterion of criteria) {
      const note = uniqueCards[i].evidence?.[criterion.key];
      if (typeof note !== "string" || note.trim().length < 3) {
        flags.push({
          code: "missing_evidence",
          criterion: criterion.key,
          detail: `Missing evidence for ${criterion.label}.`,
          reviewers: [uniqueCards[i].reviewerEmail],
        });
      }
    }
  }

  // Conflicting gate decisions per code across reviewers.
  const byCode = new Map();
  for (const gate of gates) {
    if (!byCode.has(gate.code)) byCode.set(gate.code, []);
    byCode.get(gate.code).push(gate);
  }
  for (const [code, rows] of byCode) {
    const statuses = new Set(rows.map((row) => row.status));
    if (statuses.has("confirmed") && (statuses.has("cleared") || statuses.has("dismissed"))) {
      flags.push({
        code: "gate_conflict",
        gate: code,
        detail: `Reviewers disagree on critical gate ${code}.`,
      });
    }
  }

  const confirmedGates = gates.filter((gate) => gate.status === "confirmed");
  const openGates = gates.filter((gate) => gate.status === "open");
  for (const gate of openGates) {
    flags.push({
      code: "open_critical_gate",
      gate: gate.code,
      detail: `Critical gate ${gate.code} is still open and must be resolved before hiring decisions.`,
    });
  }
  const requiresAdjudication = flags.length > 0 || confirmedGates.length > 0 || openGates.length > 0;

  return {
    scoringVersion: SCORING_VERSION,
    scorecardCount: uniqueCards.length,
    scorecards: totals,
    average,
    band: average === null ? null : bandFor(average, bands),
    flags,
    gates: {
      confirmed: confirmedGates.map((gate) => gate.code),
      open: openGates.map((gate) => gate.code),
      blocksWithoutResolution: confirmedGates.length > 0,
    },
    requiresAdjudication,
    advisoryOnly: true,
    note: "Bands and scores are advisory evidence for accountable human reviewers. They never hire, reject or issue an offer.",
  };
}

export { DEFAULT_BANDS, DEFAULT_CRITERIA };
