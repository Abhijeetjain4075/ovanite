import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gte, lte, ne, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  automatedAssessmentRuns,
  decisions,
  evaluations,
  portalAuditChainState,
  portalAuditEvents,
  rubricVersions,
  submissions,
  termsVersions,
  users,
  validationResults,
  withdrawals,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import { unwrapDatabaseError } from "../_core/redact";
import { ownerProcedure, protectedProcedure, reviewerProcedure, router, staffProcedure } from "../_core/trpc";
import { ACTIVE_PARTICIPANT_WITHDRAWAL_STATES, canTransition, type SubmissionStatus } from "./lifecycle";
import { DEFAULT_RUBRIC } from "./defaults";
import { declarationsSchema, draftDataSchema, parsePublicGitHubRepository, REQUIRED_DECLARATIONS, submissionDataSchema, urlFilterSchema, VALIDATION_CHECK_IDS, validationOutcome } from "./validation";
import { assessmentConfigurationProblem, AssessmentDispatchError, ASSESSMENT_PIPELINE_VERSION, assessmentWorkflowUrl, dispatchStaticAssessment, resolvePublicGitHubRevision } from "./assessment";
import { OPERATOR_CANCELLED_ERROR_CODE, isActiveAssessmentRun, staleAssessmentRunReason } from "./assessmentRecovery";
import { ASSIGNABLE_STAFF_ROLES, describeRoleAssignmentRefusal, evaluateRoleAssignment, planRoleAssignment } from "./staff";
import { appendAuditEvent, lockAuditChainState, verifyAuditChain } from "./auditChain";

const submissionIdSchema = z.string().uuid();
const versionSchema = z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const MAX_DRAFTS_PER_USER = 20;
const criteriaSchema = z.array(z.object({
  id: z.string().trim().min(2).max(64).regex(/^[a-z0-9-]+$/),
  label: z.string().trim().min(2).max(120),
  description: z.string().trim().min(2).max(500),
  weight: z.number().int().min(1).max(100),
})).min(1).max(20).refine(items => new Set(items.map(item => item.id)).size === items.length, "Criterion IDs must be unique.").refine(items => items.reduce((total, item) => total + item.weight, 0) === 100, "Rubric weights must total 100%.");
const staffFilterSchema = urlFilterSchema.safeExtend({
  status: z.enum(["draft", "submitted", "terms_accepted", "validation", "evaluation", "eligible", "not_eligible", "selected", "rejected", "withdrawn", "archived"]).optional(),
});

/**
 * Map a duplicate-key race (including DrizzleQueryError wrappers whose mysql2
 * driver error sits on `error.cause`) onto HTTP 409 CONFLICT.
 */
export function rethrowDuplicateAsConflict(error: unknown, message: string): never {
  const unwrapped = unwrapDatabaseError(error);
  if (unwrapped.code === "ER_DUP_ENTRY" || unwrapped.errno === 1062) {
    throw new TRPCError({ code: "CONFLICT", message });
  }
  throw error;
}

function requireDatabase() {
  return getDb().then(db => {
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The portal database is unavailable." });
    return db;
  });
}

const MAX_SUBMISSIONS_PER_USER = 25;
const UNSAFE_REPO_PATH_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const PARTICIPANT_VISIBLE_EVENTS = new Set([
  "draft_created",
  "draft_saved",
  "submission_received",
  "terms_accepted",
  "participant_update",
  "participant_withdrawal",
  "status_changed",
  "validation_recorded",
  "evaluation_submitted",
  "submission_archived",
  "automated_assessment_requested",
  "automated_assessment_dispatched",
  "automated_assessment_completed",
  "automated_assessment_failed",
  "automated_assessment_cancelled",
]);

export function normalizeRepositoryKey(value: string): string {
  if (!value) return "";
  const url = new URL(value);
  const hostNoDot = url.hostname.toLowerCase().replace(/\.$/, "");
  const isGitHub = hostNoDot === "github.com" || hostNoDot === "www.github.com";
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    decodedPath = url.pathname;
  }
  decodedPath = decodedPath.replace(UNSAFE_REPO_PATH_CHARS, "").trim();
  if (isGitHub) {
    const normalizedInput = new URL(`https://github.com${decodedPath.startsWith("/") ? "" : "/"}${decodedPath}`);
    const parsed = parsePublicGitHubRepository(normalizedInput.toString());
    if (parsed) {
      return `github.com/${parsed.fullName}`.toLowerCase();
    }
  }
  const canonicalHost = isGitHub ? "github.com" : (url.port ? `${hostNoDot}:${url.port}` : hostNoDot);
  const path = decodedPath.replace(/\/+/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  return `${canonicalHost}${path}`.toLowerCase();
}

function affectedRowCount(result: unknown): number | null {
  const header = Array.isArray(result) ? result[0] : result;
  if (typeof header === "object" && header !== null && typeof (header as { affectedRows?: unknown }).affectedRows === "number") {
    return (header as { affectedRows: number }).affectedRows;
  }
  return null;
}

function auditValues(input: {
  submissionId?: string | null;
  actorId?: number | null;
  actorRole: string;
  eventType: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  details?: Record<string, unknown> | null;
}) {
  return {
    submissionId: input.submissionId ?? null,
    actorId: input.actorId ?? null,
    actorRole: input.actorRole,
    eventType: input.eventType,
    fromStatus: input.fromStatus ?? null,
    toStatus: input.toStatus ?? null,
    details: input.details ?? null,
  };
}

async function latestPublishedTerms() {
  const db = await requireDatabase();
  const [terms] = await db.select({
    version: termsVersions.version,
    status: termsVersions.status,
    title: termsVersions.title,
    content: termsVersions.content,
    declarations: termsVersions.declarations,
    publishedAt: termsVersions.publishedAt,
  }).from(termsVersions)
    .where(eq(termsVersions.status, "published"))
    .orderBy(desc(termsVersions.publishedAt), desc(termsVersions.version)).limit(1);
  return terms ?? null;
}

async function latestPublishedRubric() {
  const db = await requireDatabase();
  const [rubric] = await db.select().from(rubricVersions)
    .where(eq(rubricVersions.status, "published"))
    .orderBy(desc(rubricVersions.publishedAt), desc(rubricVersions.version)).limit(1);
  return rubric ?? null;
}

export const portalRouter = router({
  /**
   * Owner-only staff provisioning. Before this procedure existed, roles could
   * only be changed by editing the database directly, which left no attributable
   * approval trail. Every change here is validated by policy and audited.
   */
  staff: router({
    list: ownerProcedure
      .input(z.object({
        page: z.number().int().min(1).max(1000).default(1),
        pageSize: z.number().int().min(1).max(200).default(200),
      }).optional())
      .query(async ({ input }) => {
        const db = await requireDatabase();
        const page = input?.page ?? 1;
        const pageSize = input?.pageSize ?? 200;
        return db.select({
          id: users.id,
          name: users.name,
          email: users.email,
          openId: users.openId,
          legacyRole: users.role,
          portalRole: users.portalRole,
          lastSignedIn: users.lastSignedIn,
        }).from(users)
          .orderBy(desc(users.lastSignedIn), desc(users.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize);
      }),

    assignRole: ownerProcedure.input(z.object({
      openId: z.string().trim().min(1).max(64),
      role: z.enum(ASSIGNABLE_STAFF_ROLES),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const decision = evaluateRoleAssignment({
        actorRole: ctx.portalRole,
        actorOpenId: ctx.user.openId,
        targetOpenId: input.openId,
        ownerOpenId: ENV.ownerOpenId,
        nextRole: input.role,
      });
      if (!decision.allowed) {
        throw new TRPCError({
          code: decision.reason === "not_owner" ? "FORBIDDEN" : "PRECONDITION_FAILED",
          message: describeRoleAssignmentRefusal(decision.reason),
        });
      }

      return db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [target] = await tx.select({
          id: users.id,
          openId: users.openId,
          portalRole: users.portalRole,
          legacyRole: users.role,
        })
          .from(users)
          .where(eq(users.openId, input.openId))
          .limit(1)
          .for("update");
        if (!target || target.openId !== input.openId) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No portal user matches that identity. The person must sign in once before a role can be assigned.",
          });
        }
        const rechecked = evaluateRoleAssignment({
          actorRole: ctx.portalRole,
          actorOpenId: ctx.user.openId,
          targetOpenId: target.openId,
          ownerOpenId: ENV.ownerOpenId,
          nextRole: input.role,
        });
        if (!rechecked.allowed) {
          throw new TRPCError({
            code: rechecked.reason === "not_owner" ? "FORBIDDEN" : "PRECONDITION_FAILED",
            message: describeRoleAssignmentRefusal(rechecked.reason),
          });
        }
        const plan = planRoleAssignment({
          portalRole: target.portalRole,
          legacyRole: target.legacyRole,
        }, input.role);
        if (!plan.changed) {
          return { changed: false as const, role: input.role, userId: target.id };
        }
        await tx.update(users)
          .set({ ...plan.values, updatedAt: new Date() })
          .where(eq(users.id, target.id));
        await appendAuditEvent(tx, auditValues({
          actorId: ctx.user.id,
          actorRole: ctx.portalRole,
          eventType: "staff_role_assigned",
          details: {
            targetUserId: target.id,
            targetOpenId: target.openId,
            fromPortalRole: target.portalRole,
            toPortalRole: input.role,
            fromLegacyRole: target.legacyRole,
            toLegacyRole: "user",
          },
        }));
        return { changed: true as const, role: input.role, userId: target.id };
      });
    }),
  }),

  /**
   * Owner-only integrity check over the append-only audit log. Recomputes the
   * hash chain and reports the first row that no longer matches, so an edited
   * or deleted record is attributable to a specific event id.
   */
  audit: router({
    verify: ownerProcedure
      .input(z.object({
        afterId: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(10000).default(10000),
      }).optional())
      .query(async ({ input }) => {
        const db = await requireDatabase();
        const verificationLimit = input?.limit ?? 10000;
        const afterId = input?.afterId ?? 0;
        // Keep count, prefix/page, latest row, and checkpoint in one consistent
        // database snapshot so a concurrent append cannot produce a false alarm.
        return db.transaction(async tx => {
          const [total] = await tx.select({ value: count() }).from(portalAuditEvents);
          let initialPrevHash: string | null = null;
          if (afterId > 0) {
            const [anchor] = await tx.select({ hash: portalAuditEvents.hash })
              .from(portalAuditEvents)
              .where(lte(portalAuditEvents.id, afterId))
              .orderBy(desc(portalAuditEvents.id))
              .limit(1);
            initialPrevHash = anchor?.hash ?? null;
          }
          const rows = afterId > 0
            ? await tx.select().from(portalAuditEvents)
                .where(sql`${portalAuditEvents.id} > ${afterId}`)
                .orderBy(portalAuditEvents.id)
                .limit(verificationLimit)
            : await tx.select().from(portalAuditEvents)
                .orderBy(portalAuditEvents.id)
                .limit(verificationLimit);
          const [latest] = await tx.select({ hash: portalAuditEvents.hash })
            .from(portalAuditEvents)
            .orderBy(desc(portalAuditEvents.id))
            .limit(1);
          const [chainState] = await tx.select({ tipHash: portalAuditChainState.tipHash })
            .from(portalAuditChainState)
            .where(eq(portalAuditChainState.id, 1))
            .limit(1);
          const totalEvents = Number(total?.value ?? rows.length);
          const tipMatches = Boolean(chainState) && (latest?.hash ?? null) === (chainState.tipHash ?? null);
          const lastId = rows.length > 0 ? rows[rows.length - 1].id : afterId;
          return {
            ...verifyAuditChain(rows, initialPrevHash),
            verifiedEvents: rows.length,
            totalEvents,
            truncated: totalEvents > rows.length && afterId === 0,
            nextAfterId: rows.length === verificationLimit ? lastId : null,
            chainStatePresent: Boolean(chainState),
            tipMatches,
          };
        });
      }),
  }),

  currentTerms: router({
    get: protectedProcedure.query(async () => latestPublishedTerms()),
  }),

  mySubmissions: protectedProcedure
    .input(z.object({
      page: z.number().int().min(1).max(1000).default(1),
      pageSize: z.number().int().min(1).max(100).default(100),
    }).optional())
    .query(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const page = input?.page ?? 1;
      const pageSize = input?.pageSize ?? 100;
      return db.select({
        id: submissions.id,
        projectName: submissions.projectName,
        category: submissions.category,
        status: submissions.status,
        termsVersion: submissions.termsVersion,
        submittedAt: submissions.submittedAt,
        createdAt: submissions.createdAt,
        updatedAt: submissions.updatedAt,
      }).from(submissions)
        .where(eq(submissions.participantId, ctx.user.id))
        .orderBy(desc(submissions.updatedAt), desc(submissions.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
    }),

  latestDraft: protectedProcedure.query(async ({ ctx }) => {
    const db = await requireDatabase();
    const [draft] = await db.select().from(submissions)
      .where(and(eq(submissions.participantId, ctx.user.id), eq(submissions.status, "draft")))
      .orderBy(desc(submissions.updatedAt), desc(submissions.id)).limit(1);
    return draft ? { id: draft.id, data: draft.draftData ?? {} } : null;
  }),

  saveDraft: protectedProcedure.input(z.object({ id: submissionIdSchema.optional(), data: draftDataSchema })).mutation(async ({ ctx, input }) => {
    const db = await requireDatabase();
    const id = input.id ?? randomUUID();
    if (input.id) {
      // Lock the audit chain head first, then the draft row, so all transactions
      // share one global lock order and cannot AB-BA deadlock.
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [existing] = await tx.select({ id: submissions.id, status: submissions.status, draftData: submissions.draftData })
          .from(submissions)
          .where(and(eq(submissions.id, id), eq(submissions.participantId, ctx.user.id)))
          .limit(1)
          .for("update");
        if (!existing || existing.status !== "draft") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found or no longer editable." });
        }
        const unchanged = JSON.stringify(existing.draftData ?? {}) === JSON.stringify(input.data);
        if (unchanged) return;
        const updateResult = await tx.update(submissions).set({ draftData: input.data, updatedAt: new Date() })
          .where(and(eq(submissions.id, id), eq(submissions.participantId, ctx.user.id), eq(submissions.status, "draft")));
        const affected = affectedRowCount(updateResult);
        if (affected !== null && affected !== 1) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found or no longer editable." });
        }
        await appendAuditEvent(tx, auditValues({
          submissionId: id, actorId: ctx.user.id, actorRole: "participant", eventType: "draft_saved",
        }));
      });
    } else {
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [participant] = await tx.select({ id: users.id }).from(users)
          .where(eq(users.id, ctx.user.id)).limit(1).for("update");
        if (!participant) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Participant account is unavailable." });
        }
        const [draftCountRow] = await tx.select({ value: count() }).from(submissions)
          .where(and(eq(submissions.participantId, ctx.user.id), eq(submissions.status, "draft")));
        if (Number(draftCountRow?.value ?? 0) >= MAX_DRAFTS_PER_USER) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `You can keep at most ${MAX_DRAFTS_PER_USER} active drafts. Continue or submit an existing draft.`,
          });
        }
        await tx.insert(submissions).values({ id, participantId: ctx.user.id, status: "draft", draftData: input.data });
        await appendAuditEvent(tx, auditValues({
          submissionId: id, actorId: ctx.user.id, actorRole: "participant", eventType: "draft_created",
        }));
      });
    }
    return { id, savedAt: new Date() };
  }),

  submit: protectedProcedure.input(z.object({
    id: submissionIdSchema,
    termsVersion: versionSchema,
    data: submissionDataSchema,
    declarations: declarationsSchema,
  })).mutation(async ({ ctx, input }) => {
    const db = await requireDatabase();
    const repositoryKey = normalizeRepositoryKey(input.data.repositoryUrl);
    if (repositoryKey.length > 512) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Repository URL canonical key exceeds the maximum allowed length." });
    }
    const acceptedAt = new Date();
    try {
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [currentTerms] = await tx.select().from(termsVersions)
          .where(eq(termsVersions.status, "published"))
          .orderBy(desc(termsVersions.publishedAt), desc(termsVersions.version))
          .limit(1).for("update");
        if (!currentTerms || currentTerms.version !== input.termsVersion) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Program terms have changed. Review the current version before submitting." });
        }
        const [submittedCountRow] = await tx.select({ value: count() }).from(submissions)
          .where(and(eq(submissions.participantId, ctx.user.id), ne(submissions.status, "draft")));
        if (Number(submittedCountRow?.value ?? 0) >= MAX_SUBMISSIONS_PER_USER) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `You can submit at most ${MAX_SUBMISSIONS_PER_USER} entries per account.`,
          });
        }
        const [existing] = await tx.select().from(submissions)
          .where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id)))
          .limit(1).for("update");
        if (!existing || existing.status !== "draft") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Draft not found or already submitted." });
        }
        if (repositoryKey) {
          const [submittedDuplicate] = await tx.select({ id: submissions.id }).from(submissions)
            .where(and(eq(submissions.repositoryKey, repositoryKey), ne(submissions.status, "withdrawn"))).limit(1);
          if (submittedDuplicate && submittedDuplicate.id !== input.id) {
            throw new TRPCError({ code: "CONFLICT", message: "A submission already uses this repository. Review your project link or contact Ovanite program support." });
          }
        }
        await tx.update(submissions).set({
          ...input.data,
          repositoryKey: repositoryKey || null,
          draftData: null,
          declarations: input.declarations,
          termsVersion: currentTerms.version,
          termsAcceptedAt: acceptedAt,
          submittedAt: acceptedAt,
          status: "submitted",
          updatedAt: acceptedAt,
        }).where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id), eq(submissions.status, "draft")));
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: "participant", eventType: "submission_received",
          fromStatus: "draft", toStatus: "submitted", details: { termsVersion: currentTerms.version },
        }));
        await tx.update(submissions).set({ status: "terms_accepted", updatedAt: acceptedAt })
          .where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id), eq(submissions.status, "submitted")));
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: "participant", eventType: "terms_accepted",
          fromStatus: "submitted", toStatus: "terms_accepted",
          details: { termsVersion: currentTerms.version, acceptedAt: acceptedAt.toISOString() },
        }));
      });
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      rethrowDuplicateAsConflict(
        error,
        "A submission already uses this repository. Review your project link or contact Ovanite program support.",
      );
    }
    return { id: input.id, status: "terms_accepted" as const, submittedAt: acceptedAt, termsVersion: input.termsVersion };
  }),

  updateSubmitted: protectedProcedure.input(z.object({ id: submissionIdSchema, data: submissionDataSchema })).mutation(async ({ ctx, input }) => {
    const db = await requireDatabase();
    const repositoryKey = normalizeRepositoryKey(input.data.repositoryUrl);
    if (repositoryKey.length > 512) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Repository URL canonical key exceeds the maximum allowed length." });
    }
    try {
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [existing] = await tx.select().from(submissions)
          .where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id)))
          .limit(1).for("update");
        if (!existing || existing.status !== "terms_accepted") {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Project details can only be updated before validation begins." });
        }
        const unchanged = (Object.keys(input.data) as Array<keyof typeof input.data>).every(
          key => (existing[key] ?? "") === (input.data[key] ?? ""),
        );
        if (unchanged) return;
        if (repositoryKey) {
          const [duplicate] = await tx.select({ id: submissions.id }).from(submissions)
            .where(and(eq(submissions.repositoryKey, repositoryKey), ne(submissions.status, "withdrawn"))).limit(1);
          if (duplicate && duplicate.id !== input.id) {
            throw new TRPCError({ code: "CONFLICT", message: "A submission already uses this repository. Review your project link or contact Ovanite program support." });
          }
        }
        const now = new Date();
        const repositoryChanged = (existing.repositoryUrl ?? "") !== (input.data.repositoryUrl ?? "");
        if (repositoryChanged) {
          const activeRuns = await tx.select({ id: automatedAssessmentRuns.id, status: automatedAssessmentRuns.status, sourceSha: automatedAssessmentRuns.sourceSha })
            .from(automatedAssessmentRuns)
            .where(and(
              eq(automatedAssessmentRuns.submissionId, input.id),
              or(
                eq(automatedAssessmentRuns.status, "queued"),
                eq(automatedAssessmentRuns.status, "dispatched"),
                eq(automatedAssessmentRuns.status, "running"),
              ),
            )).for("update");
          for (const run of activeRuns) {
            await tx.update(automatedAssessmentRuns).set({
              status: "cancelled", errorCode: OPERATOR_CANCELLED_ERROR_CODE, finishedAt: now, updatedAt: now,
            }).where(and(eq(automatedAssessmentRuns.id, run.id), eq(automatedAssessmentRuns.status, run.status)));
            await appendAuditEvent(tx, auditValues({
              submissionId: input.id, actorId: ctx.user.id, actorRole: "participant",
              eventType: "automated_assessment_cancelled",
              details: { assessmentRunId: run.id, sourceSha: run.sourceSha, previousStatus: run.status, reason: "repository_url_changed" },
            }));
          }
        }
        await tx.update(submissions).set({
          ...input.data, repositoryKey: repositoryKey || null, updatedAt: now,
        }).where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id), eq(submissions.status, "terms_accepted")));
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: "participant", eventType: "participant_update",
          details: { scope: "project_details" },
        }));
      });
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      rethrowDuplicateAsConflict(
        error,
        "A submission already uses this repository. Review your project link or contact Ovanite program support.",
      );
    }
    return { updated: true };
  }),

  detailMine: protectedProcedure.input(z.object({ id: submissionIdSchema })).query(async ({ ctx, input }) => {
    const db = await requireDatabase();
    const [record] = await db.select().from(submissions)
      .where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id))).limit(1);
    if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
    const rawHistory = await db.select({ eventType: portalAuditEvents.eventType, fromStatus: portalAuditEvents.fromStatus, toStatus: portalAuditEvents.toStatus, createdAt: portalAuditEvents.createdAt })
      .from(portalAuditEvents).where(eq(portalAuditEvents.submissionId, record.id)).orderBy(desc(portalAuditEvents.createdAt), desc(portalAuditEvents.id)).limit(200);
    const history = rawHistory.filter(item => PARTICIPANT_VISIBLE_EVENTS.has(item.eventType));
    const [validation] = await db.select({ outcome: validationResults.outcome, createdAt: validationResults.createdAt })
      .from(validationResults).where(eq(validationResults.submissionId, record.id)).orderBy(desc(validationResults.createdAt), desc(validationResults.id)).limit(1);
    const [evaluation] = await db.select({ id: evaluations.id, overallScore: evaluations.overallScore, createdAt: evaluations.createdAt })
      .from(evaluations).where(eq(evaluations.submissionId, record.id)).orderBy(desc(evaluations.createdAt), desc(evaluations.id)).limit(1);
    const acceptedTerms = record.termsVersion
      ? (await db.select({ version: termsVersions.version, title: termsVersions.title, content: termsVersions.content, declarations: termsVersions.declarations, publishedAt: termsVersions.publishedAt })
          .from(termsVersions).where(eq(termsVersions.version, record.termsVersion)).limit(1))[0] ?? null
      : null;
    return {
      record,
      acceptedTerms,
      history,
      validation: validation ?? null,
      evaluation: evaluation ? { submittedAt: evaluation.createdAt, available: record.status === "selected" || record.status === "rejected" || record.status === "archived" } : null,
    };
  }),

  withdraw: protectedProcedure.input(z.object({ id: submissionIdSchema, reason: z.string().trim().max(1000).optional() })).mutation(async ({ ctx, input }) => {
    const db = await requireDatabase();
    await db.transaction(async tx => {
      await lockAuditChainState(tx);
      const [record] = await tx.select().from(submissions)
        .where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id)))
        .limit(1).for("update");
      if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
      if (!ACTIVE_PARTICIPANT_WITHDRAWAL_STATES.includes(record.status)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This submission cannot be withdrawn in its current status." });
      }
      const now = new Date();
      await tx.update(submissions).set({ status: "withdrawn", updatedAt: now })
        .where(and(eq(submissions.id, input.id), eq(submissions.participantId, ctx.user.id), eq(submissions.status, record.status)));
      await tx.insert(withdrawals).values({ submissionId: input.id, participantId: ctx.user.id, reason: input.reason || null });
      const activeRuns = await tx.select({ id: automatedAssessmentRuns.id, status: automatedAssessmentRuns.status, sourceSha: automatedAssessmentRuns.sourceSha })
        .from(automatedAssessmentRuns)
        .where(and(
          eq(automatedAssessmentRuns.submissionId, input.id),
          or(
            eq(automatedAssessmentRuns.status, "queued"),
            eq(automatedAssessmentRuns.status, "dispatched"),
            eq(automatedAssessmentRuns.status, "running"),
          ),
        )).for("update");
      for (const run of activeRuns) {
        await tx.update(automatedAssessmentRuns).set({
          status: "cancelled", errorCode: OPERATOR_CANCELLED_ERROR_CODE, finishedAt: now, updatedAt: now,
        }).where(and(eq(automatedAssessmentRuns.id, run.id), eq(automatedAssessmentRuns.status, run.status)));
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: "participant",
          eventType: "automated_assessment_cancelled",
          details: { assessmentRunId: run.id, sourceSha: run.sourceSha, previousStatus: run.status, reason: "participant_withdrawal" },
        }));
      }
      await appendAuditEvent(tx, auditValues({
        submissionId: input.id, actorId: ctx.user.id, actorRole: "participant", eventType: "participant_withdrawal",
        fromStatus: record.status, toStatus: "withdrawn", details: { reasonProvided: Boolean(input.reason) },
      }));
    });
    return { status: "withdrawn" as const };
  }),

  admin: router({
    queue: staffProcedure.input(staffFilterSchema).query(async ({ input }) => {
      const db = await requireDatabase();
      const filters = [ne(submissions.status, "draft")];
      if (input.status) filters.push(eq(submissions.status, input.status));
      if (input.category) filters.push(eq(submissions.category, input.category));
      if (input.from) filters.push(gte(submissions.submittedAt, new Date(`${input.from}T00:00:00.000Z`)));
      if (input.to) filters.push(lte(submissions.submittedAt, new Date(`${input.to}T23:59:59.999Z`)));
      if (input.q) {
        const escaped = input.q.replace(/[!%_]/g, "!$&");
        const term = `%${escaped}%`;
        filters.push(or(
          sql`${submissions.projectName} LIKE ${term} ESCAPE '!'`,
          sql`${submissions.participantName} LIKE ${term} ESCAPE '!'`,
          sql`${submissions.participantEmail} LIKE ${term} ESCAPE '!'`,
        )!);
      }
      const whereClause = filters.length ? and(...filters) : undefined;
      const [total] = await db.select({ value: count() }).from(submissions).where(whereClause);
      const rows = await db.select({ submission: submissions })
        .from(submissions).where(whereClause)
        .orderBy(desc(submissions.submittedAt), desc(submissions.id)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
      const categories = await db.selectDistinct({ category: submissions.category }).from(submissions).where(ne(submissions.status, "draft"));
      return { items: rows.map(row => row.submission), total: Number(total?.value ?? 0), page: input.page, pageSize: input.pageSize, categories: categories.map(row => row.category).filter((value): value is string => Boolean(value)) };
    }),

    detail: staffProcedure.input(z.object({ id: submissionIdSchema })).query(async ({ input }) => {
      const db = await requireDatabase();
      const [record] = await db.select({ submission: submissions, userName: users.name, userEmail: users.email })
        .from(submissions).leftJoin(users, eq(submissions.participantId, users.id))
        .where(and(eq(submissions.id, input.id), ne(submissions.status, "draft"))).limit(1);
      if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
      const [acceptedTerms] = record.submission.termsVersion
        ? await db.select().from(termsVersions).where(eq(termsVersions.version, record.submission.termsVersion)).limit(1)
        : [null];
      const validations = await db.select({ result: validationResults, evaluatorName: users.name, evaluatorRole: validationResults.validatorRole })
        .from(validationResults).leftJoin(users, eq(validationResults.validatorId, users.id))
        .where(eq(validationResults.submissionId, input.id)).orderBy(desc(validationResults.createdAt), desc(validationResults.id)).limit(200);
      const evaluationRows = await db.select({ result: evaluations, evaluatorName: users.name, evaluatorRole: evaluations.evaluatorRole })
        .from(evaluations).leftJoin(users, eq(evaluations.evaluatorId, users.id))
        .where(eq(evaluations.submissionId, input.id)).orderBy(desc(evaluations.createdAt), desc(evaluations.id)).limit(200);
      const decisionRows = await db.select({ result: decisions, decisionMakerName: users.name, decisionMakerRole: decisions.decidedByRole })
        .from(decisions).leftJoin(users, eq(decisions.decidedBy, users.id))
        .where(eq(decisions.submissionId, input.id)).orderBy(desc(decisions.decidedAt), desc(decisions.id)).limit(200);
      const events = await db.select({ event: portalAuditEvents, actorName: users.name })
        .from(portalAuditEvents).leftJoin(users, eq(portalAuditEvents.actorId, users.id))
        .where(eq(portalAuditEvents.submissionId, input.id)).orderBy(desc(portalAuditEvents.createdAt), desc(portalAuditEvents.id)).limit(200);
      return { ...record, acceptedTerms: acceptedTerms ?? null, validations, evaluations: evaluationRows, decisions: decisionRows, events };
    }),

    automatedAssessmentRuns: staffProcedure.input(z.object({ id: submissionIdSchema })).query(async ({ input }) => {
      const db = await requireDatabase();
      const rows = await db.select().from(automatedAssessmentRuns)
        .where(eq(automatedAssessmentRuns.submissionId, input.id))
        .orderBy(desc(automatedAssessmentRuns.createdAt), desc(automatedAssessmentRuns.id)).limit(20);
      const now = new Date();
      return rows.map(run => {
        const staleReason = staleAssessmentRunReason(run, now);
        return { ...run, stale: staleReason !== null, staleReason };
      });
    }),

    requestAutomatedAssessment: reviewerProcedure.input(z.object({ id: submissionIdSchema })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const configurationProblem = assessmentConfigurationProblem();
      if (configurationProblem) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: configurationProblem,
        });
      }

      const [initial] = await db.select().from(submissions).where(eq(submissions.id, input.id)).limit(1);
      if (!initial) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
      if (!["terms_accepted", "validation", "evaluation"].includes(initial.status)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "A static assessment can only be requested while the submission is in validation or evaluation, or is awaiting validation.",
        });
      }
      const repository = parsePublicGitHubRepository(initial.repositoryUrl ?? "");
      if (!repository) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Automated static assessment currently requires a public GitHub repository URL in the submitted Repository field. Other evidence links remain available for manual review.",
        });
      }

      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const recentRequests = await db.select({ id: automatedAssessmentRuns.id }).from(automatedAssessmentRuns)
        .where(and(eq(automatedAssessmentRuns.requestedBy, ctx.user.id), gte(automatedAssessmentRuns.createdAt, oneHourAgo)))
        .limit(5);
      if (recentRequests.length >= 5) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "The assessment limit is five requests per staff account per hour. Retry after older requests leave the rolling window." });
      }

      const [activeRun] = await db.select().from(automatedAssessmentRuns)
        .where(and(
          eq(automatedAssessmentRuns.submissionId, input.id),
          or(
            eq(automatedAssessmentRuns.status, "queued"),
            eq(automatedAssessmentRuns.status, "dispatched"),
            eq(automatedAssessmentRuns.status, "running"),
          ),
        ))
        .orderBy(desc(automatedAssessmentRuns.createdAt), desc(automatedAssessmentRuns.id)).limit(1);
      if (
        activeRun &&
        activeRun.sourceRepository === repository.fullName &&
        staleAssessmentRunReason(activeRun, new Date()) === null
      ) {
        return {
          id: activeRun.id, status: activeRun.status, sourceSha: activeRun.sourceSha,
          sourceRepository: activeRun.sourceRepository, workflowUrl: activeRun.workflowUrl, reused: true,
        };
      }

      let revision: { branch: string; sha: string };
      try {
        revision = await resolvePublicGitHubRevision(repository.fullName);
      } catch (error) {
        if (error instanceof AssessmentDispatchError) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
        }
        throw new TRPCError({ code: "BAD_GATEWAY", message: "GitHub metadata could not be verified. Retry later." });
      }

      const runId = randomUUID();
      const created = await db.transaction(async tx => {
        await lockAuditChainState(tx);
        // Serialize per-staff dispatches so concurrent requests cannot trivially bypass the hourly quota.
        const [requester] = await tx.select({ id: users.id }).from(users)
          .where(eq(users.id, ctx.user.id)).limit(1).for("update");
        if (!requester) throw new TRPCError({ code: "UNAUTHORIZED", message: "Reviewer account is unavailable." });
        const [current] = await tx.select().from(submissions)
          .where(eq(submissions.id, input.id)).limit(1).for("update");
        if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
        if (!["terms_accepted", "validation", "evaluation"].includes(current.status)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Submission status changed. Refresh and retry." });
        }
        if ((current.repositoryUrl ?? "") !== (initial.repositoryUrl ?? "")) {
          throw new TRPCError({ code: "CONFLICT", message: "The submission repository URL changed while resolving the commit. Refresh and retry." });
        }

        // Recover stale active runs before checking for a reusable run. Without
        // this, a cancelled or callback-lost workflow would block this
        // submission from ever being scanned again.
        const nowInTransaction = new Date();
        const activeRuns = await tx.select().from(automatedAssessmentRuns)
          .where(and(
            eq(automatedAssessmentRuns.submissionId, input.id),
            or(
              eq(automatedAssessmentRuns.status, "queued"),
              eq(automatedAssessmentRuns.status, "dispatched"),
              eq(automatedAssessmentRuns.status, "running"),
            ),
          ))
          .orderBy(desc(automatedAssessmentRuns.createdAt), desc(automatedAssessmentRuns.id)).limit(20).for("update");
        let existingRun: (typeof activeRuns)[number] | undefined;
        for (const candidate of activeRuns) {
          const reason = staleAssessmentRunReason(candidate, nowInTransaction);
          if (!reason) {
            if (candidate.sourceRepository === repository.fullName) {
              existingRun = existingRun ?? candidate;
            }
            continue;
          }
          await tx.update(automatedAssessmentRuns).set({
            status: "failed", errorCode: reason, finishedAt: nowInTransaction, updatedAt: nowInTransaction,
          }).where(eq(automatedAssessmentRuns.id, candidate.id));
          await appendAuditEvent(tx, auditValues({
            submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
            eventType: "automated_assessment_stale_recovered",
            details: {
              assessmentRunId: candidate.id, sourceSha: candidate.sourceSha,
              previousStatus: candidate.status, reason,
            },
          }));
        }
        if (existingRun) {
          return {
            id: existingRun.id, status: existingRun.status, sourceSha: existingRun.sourceSha,
            sourceRepository: existingRun.sourceRepository, workflowUrl: existingRun.workflowUrl, reused: true,
          };
        }

        const recentRequestsInTransaction = await tx.select({ id: automatedAssessmentRuns.id })
          .from(automatedAssessmentRuns)
          .where(and(
            eq(automatedAssessmentRuns.requestedBy, ctx.user.id),
            gte(automatedAssessmentRuns.createdAt, new Date(Date.now() - 60 * 60 * 1000)),
          )).limit(5);
        if (recentRequestsInTransaction.length >= 5) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "The assessment limit is five requests per staff account per hour. Retry after older requests leave the rolling window." });
        }

        await tx.insert(automatedAssessmentRuns).values({
          id: runId,
          submissionId: input.id,
          requestedBy: ctx.user.id,
          requestedRole: ctx.portalRole,
          sourceRepository: repository.fullName,
          sourceBranch: revision.branch,
          sourceSha: revision.sha,
          pipelineVersion: ASSESSMENT_PIPELINE_VERSION,
          status: "queued",
          workflowUrl: assessmentWorkflowUrl(),
        });
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
          eventType: "automated_assessment_requested",
          details: { assessmentRunId: runId, sourceRepository: repository.fullName, sourceSha: revision.sha, pipelineVersion: ASSESSMENT_PIPELINE_VERSION },
        }));
        return {
          id: runId, status: "queued" as const, sourceSha: revision.sha,
          sourceRepository: repository.fullName, workflowUrl: assessmentWorkflowUrl(), reused: false,
        };
      });

      if (created.reused) return created;
      try {
        await dispatchStaticAssessment({
          runId: created.id, submissionId: input.id,
          repository: repository.fullName, sha: revision.sha, branch: revision.branch,
        });
        await db.transaction(async tx => {
          await lockAuditChainState(tx);
          const [current] = await tx.select().from(automatedAssessmentRuns)
            .where(eq(automatedAssessmentRuns.id, created.id)).limit(1).for("update");
          // A fast worker callback may arrive before the dispatch response is processed.
          // Never downgrade running/completed state back to dispatched.
          if (current?.status === "queued") {
            await tx.update(automatedAssessmentRuns).set({ status: "dispatched", updatedAt: new Date() })
              .where(and(eq(automatedAssessmentRuns.id, created.id), eq(automatedAssessmentRuns.status, "queued")));
            await appendAuditEvent(tx, auditValues({
              submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
              eventType: "automated_assessment_dispatched",
              details: { assessmentRunId: created.id, sourceSha: revision.sha },
            }));
          }
        });
      } catch (error) {
        const safeCode = error instanceof AssessmentDispatchError ? error.code : "github_dispatch_rejected";
        const safeMessage = error instanceof AssessmentDispatchError
          ? error.message
          : "The assessment workflow could not be started.";
        // Network timeouts are ambiguous: GitHub may still have accepted the
        // workflow dispatch. Leave the run pending so a callback can settle it
        // (or stale recovery can clean it up later) rather than risking duplicates.
        if (safeCode === "github_network_error") {
          await db.transaction(async tx => {
            await lockAuditChainState(tx);
            await appendAuditEvent(tx, auditValues({
              submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
              eventType: "automated_assessment_dispatch_unconfirmed",
              details: { assessmentRunId: created.id, errorCode: safeCode, sourceSha: revision.sha },
            }));
          });
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: "The workflow dispatch outcome could not be confirmed. The run remains pending and can be reconciled if no callback arrives.",
          });
        }
        const dispatchStillFailed = await db.transaction(async tx => {
          await lockAuditChainState(tx);
          const [current] = await tx.select().from(automatedAssessmentRuns)
            .where(eq(automatedAssessmentRuns.id, created.id)).limit(1).for("update");
          if (!current || !["queued", "dispatched"].includes(current.status)) return false;
          await tx.update(automatedAssessmentRuns).set({
            status: "failed", errorCode: safeCode, finishedAt: new Date(), updatedAt: new Date(),
          }).where(eq(automatedAssessmentRuns.id, created.id));
          await appendAuditEvent(tx, auditValues({
            submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
            eventType: "automated_assessment_dispatch_failed",
            details: { assessmentRunId: created.id, errorCode: safeCode, sourceSha: revision.sha },
          }));
          return true;
        });
        if (dispatchStillFailed) {
          throw new TRPCError({ code: "BAD_GATEWAY", message: safeMessage });
        }
      }

      const [result] = await db.select().from(automatedAssessmentRuns).where(eq(automatedAssessmentRuns.id, created.id)).limit(1);
      return {
        id: created.id, status: result?.status ?? "dispatched", sourceSha: revision.sha,
        sourceRepository: repository.fullName, workflowUrl: result?.workflowUrl ?? assessmentWorkflowUrl(), reused: false,
      };
    }),

    reconcileStaleAutomatedAssessmentRuns: reviewerProcedure.input(z.object({ id: submissionIdSchema })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const now = new Date();
      const recovered = await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [submission] = await tx.select({ id: submissions.id }).from(submissions)
          .where(and(eq(submissions.id, input.id), ne(submissions.status, "draft")))
          .limit(1).for("update");
        if (!submission) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
        const activeRuns = await tx.select().from(automatedAssessmentRuns)
          .where(and(
            eq(automatedAssessmentRuns.submissionId, input.id),
            or(
              eq(automatedAssessmentRuns.status, "queued"),
              eq(automatedAssessmentRuns.status, "dispatched"),
              eq(automatedAssessmentRuns.status, "running"),
            ),
          ))
          .orderBy(desc(automatedAssessmentRuns.createdAt), desc(automatedAssessmentRuns.id)).limit(20).for("update");
        const results: Array<{ id: string; previousStatus: string; reason: string }> = [];
        for (const run of activeRuns) {
          const reason = staleAssessmentRunReason(run, now);
          if (!reason) continue;
          await tx.update(automatedAssessmentRuns).set({
            status: "failed", errorCode: reason, finishedAt: now, updatedAt: now,
          }).where(eq(automatedAssessmentRuns.id, run.id));
          await appendAuditEvent(tx, auditValues({
            submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
            eventType: "automated_assessment_stale_recovered",
            details: { assessmentRunId: run.id, sourceSha: run.sourceSha, previousStatus: run.status, reason },
          }));
          results.push({ id: run.id, previousStatus: run.status, reason });
        }
        return results;
      });
      return { recovered, checkedAt: now.toISOString() };
    }),

    cancelAutomatedAssessmentRun: reviewerProcedure.input(z.object({
      id: submissionIdSchema, runId: z.string().uuid(),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      return db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [run] = await tx.select().from(automatedAssessmentRuns)
          .where(and(eq(automatedAssessmentRuns.id, input.runId), eq(automatedAssessmentRuns.submissionId, input.id)))
          .limit(1).for("update");
        if (!run) throw new TRPCError({ code: "NOT_FOUND", message: "Assessment run not found." });
        if (!isActiveAssessmentRun(run.status)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a queued, dispatched, or running assessment can be cancelled." });
        }
        const now = new Date();
        await tx.update(automatedAssessmentRuns).set({
          status: "cancelled", errorCode: OPERATOR_CANCELLED_ERROR_CODE, finishedAt: now, updatedAt: now,
        }).where(and(eq(automatedAssessmentRuns.id, run.id), eq(automatedAssessmentRuns.status, run.status)));
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
          eventType: "automated_assessment_cancelled",
          details: { assessmentRunId: run.id, sourceSha: run.sourceSha, previousStatus: run.status },
        }));
        return { id: run.id, status: "cancelled" as const };
      });
    }),

    evaluationQueue: staffProcedure.query(async () => {
      const db = await requireDatabase();
      const rows = await db.select({ submission: submissions })
        .from(submissions).where(eq(submissions.status, "evaluation"))
        .orderBy(desc(submissions.updatedAt), desc(submissions.id)).limit(100);
      const rubric = await latestPublishedRubric();
      return { items: rows.map(row => row.submission), rubric };
    }),

    saveValidation: reviewerProcedure.input(z.object({
      id: submissionIdSchema,
      checks: z.record(z.string(), z.boolean()).refine(value =>
        Object.keys(value).length === VALIDATION_CHECK_IDS.length && VALIDATION_CHECK_IDS.every(id => Object.hasOwn(value, id)),
      "Record each required validation check."),
      notes: z.string().trim().max(5000).optional(),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const result = await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [record] = await tx.select().from(submissions)
          .where(eq(submissions.id, input.id)).limit(1).for("update");
        if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
        if (record.status !== "validation") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Validation results can only be recorded during validation." });
        // Compute before the write and store that same value: referencing the
        // enclosing `const` here read an uninitialized binding and threw.
        const outcome = validationOutcome(input.checks);
        await tx.insert(validationResults).values({ submissionId: input.id, outcome, checks: input.checks, notes: input.notes || null, validatorId: ctx.user.id, validatorRole: ctx.portalRole });
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "validation_recorded",
          details: { outcome, checkCount: Object.keys(input.checks).length },
        }));
        return outcome;
      });
      return { outcome: result };
    }),

    advance: reviewerProcedure.input(z.object({
      id: submissionIdSchema,
      to: z.enum(["validation", "evaluation", "eligible", "not_eligible", "selected", "rejected", "archived"]),
      note: z.string().trim().max(5000).optional(),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [record] = await tx.select().from(submissions).where(eq(submissions.id, input.id)).limit(1).for("update");
        if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
        if (!canTransition(record.status as SubmissionStatus, input.to)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Cannot move a submission from ${record.status} to ${input.to}.` });
        }
        if (input.to === "archived" && ctx.portalRole !== "owner") {
          throw new TRPCError({ code: "FORBIDDEN", message: "Only the owner can archive a record." });
        }
        if (input.to === "evaluation") {
          const [validation] = await tx.select().from(validationResults)
            .where(eq(validationResults.submissionId, input.id))
            .orderBy(desc(validationResults.createdAt), desc(validationResults.id)).limit(1);
          if (!validation || validation.outcome !== "pass") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A passing validation record is required before evaluation." });
        }
        if (["eligible", "not_eligible", "selected", "rejected"].includes(input.to)) {
          const [evaluation] = await tx.select({ id: evaluations.id }).from(evaluations)
            .where(eq(evaluations.submissionId, input.id))
            .orderBy(desc(evaluations.createdAt), desc(evaluations.id)).limit(1);
          if (!evaluation) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A submitted rubric evaluation is required before a decision." });
        }
        await tx.update(submissions).set({ status: input.to, updatedAt: new Date() })
          .where(and(eq(submissions.id, input.id), eq(submissions.status, record.status)));
        if (["eligible", "not_eligible", "selected", "rejected"].includes(input.to)) {
          await tx.insert(decisions).values({ submissionId: input.id, decision: input.to as "eligible" | "not_eligible" | "selected" | "rejected", note: input.note || null, decidedBy: ctx.user.id, decidedByRole: ctx.portalRole });
        }
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: input.to === "archived" ? "submission_archived" : "status_changed",
          fromStatus: record.status, toStatus: input.to, details: input.note ? { noteProvided: true } : null,
        }));
      });
      return { status: input.to };
    }),

    saveEvaluation: reviewerProcedure.input(z.object({
      id: submissionIdSchema,
      rubricVersion: versionSchema.optional(),
      scores: z.record(z.string(), z.number().int().min(0).max(5)),
      // Bound the number of notes: an unbounded record is unbounded JSON growth
      // in a column that reviewers control.
      criterionNotes: z.record(z.string().max(64), z.string().trim().max(2000)).refine(
        value => Object.keys(value).length <= 50,
        "Attach notes to at most 50 criteria.",
      ),
      notes: z.string().trim().max(5000).optional(),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const result = await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [record] = await tx.select().from(submissions)
          .where(eq(submissions.id, input.id)).limit(1).for("update");
        if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found." });
        if (record.status !== "evaluation") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Rubric scoring is only available while the submission is in evaluation." });
        const [rubric] = await tx.select().from(rubricVersions)
          .where(eq(rubricVersions.status, "published"))
          .orderBy(desc(rubricVersions.publishedAt), desc(rubricVersions.version)).limit(1).for("update");
        if (!rubric) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "An owner must publish a rubric before scoring." });
        if (input.rubricVersion && rubric.version !== input.rubricVersion) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The published rubric changed. Reload and score against the current version." });
        }
        const expectedIds = new Set(rubric.criteria.map(criterion => criterion.id));
        const expected = [...expectedIds].sort();
        if (JSON.stringify(Object.keys(input.scores).sort()) !== JSON.stringify(expected)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Score every criterion in the current published rubric." });
        }
        for (const noteKey of Object.keys(input.criterionNotes)) {
          if (!expectedIds.has(noteKey)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Criterion notes must match criteria in the published rubric." });
          }
        }
        // `evaluations.overallScore` is an INT column in MySQL (0001_youthful_vector.sql);
        // store the rounded integer 0-5 score to stay schema-compatible.
        const weightedScore = Math.round(rubric.criteria.reduce((total, criterion) => total + input.scores[criterion.id] * criterion.weight, 0) / 100);
        await tx.insert(evaluations).values({
          submissionId: input.id, evaluatorId: ctx.user.id, evaluatorRole: ctx.portalRole, rubricVersion: rubric.version,
          scores: input.scores, criterionNotes: input.criterionNotes, notes: input.notes || null, overallScore: weightedScore,
        });
        await appendAuditEvent(tx, auditValues({
          submissionId: input.id, actorId: ctx.user.id, actorRole: ctx.portalRole,
          eventType: "evaluation_submitted", details: { rubricVersion: rubric.version, overallScore: weightedScore },
        }));
        return { overallScore: weightedScore, rubricVersion: rubric.version };
      });
      return result;
    }),

    termsVersions: staffProcedure.query(async () => {
      const db = await requireDatabase();
      return db.select().from(termsVersions).orderBy(desc(termsVersions.createdAt), desc(termsVersions.version));
    }),

    createTermsDraft: ownerProcedure.input(z.object({
      version: versionSchema,
      title: z.string().trim().min(2).max(200),
      content: z.string().trim().min(10).max(50000),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const [existing] = await db.select({ version: termsVersions.version }).from(termsVersions).where(eq(termsVersions.version, input.version)).limit(1);
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "That terms version already exists. Create a new version identifier." });
      try {
        await db.transaction(async tx => {
          await lockAuditChainState(tx);
          await tx.insert(termsVersions).values({
            version: input.version, title: input.title, content: input.content,
            declarations: REQUIRED_DECLARATIONS.map(declaration => declaration.label), createdBy: ctx.user.id,
          });
          await appendAuditEvent(tx, auditValues({ actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "terms_draft_created", details: { version: input.version } }));
        });
      } catch (error) {
        rethrowDuplicateAsConflict(error, "That terms version already exists. Create a new version identifier.");
      }
      return { version: input.version, status: "draft" as const };
    }),

    updateTermsDraft: ownerProcedure.input(z.object({
      version: versionSchema,
      title: z.string().trim().min(2).max(200),
      content: z.string().trim().min(10).max(50000),
    })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [draft] = await tx.select().from(termsVersions).where(eq(termsVersions.version, input.version)).limit(1).for("update");
        if (!draft || draft.status !== "draft") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Published or retired terms versions are immutable. Create a new draft." });
        await tx.update(termsVersions).set({ title: input.title, content: input.content, updatedAt: new Date() })
          .where(and(eq(termsVersions.version, input.version), eq(termsVersions.status, "draft")));
        await appendAuditEvent(tx, auditValues({ actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "terms_draft_updated", details: { version: input.version } }));
      });
      return { version: input.version, status: "draft" as const };
    }),

    publishTerms: ownerProcedure.input(z.object({ version: versionSchema })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      await db.transaction(async tx => {
        // Serialize publish operations using the singleton audit chain lock
        // before mutating status rows so only one terms version stays published.
        await lockAuditChainState(tx);
        const [draft] = await tx.select().from(termsVersions).where(eq(termsVersions.version, input.version)).limit(1).for("update");
        if (!draft || draft.status !== "draft") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a draft terms version can be published." });
        if (draft.content.includes("CONFIGURABLE PROGRAM TERMS — PLACEHOLDER")) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Replace placeholder terms copy with approved legal text before publishing." });
        }
        await tx.update(termsVersions).set({ status: "retired", updatedAt: new Date() }).where(eq(termsVersions.status, "published"));
        await tx.update(termsVersions).set({ status: "published", publishedBy: ctx.user.id, publishedAt: new Date(), updatedAt: new Date() }).where(eq(termsVersions.version, input.version));
        await appendAuditEvent(tx, auditValues({ actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "terms_version_published", details: { version: input.version } }));
      });
      return { version: input.version, status: "published" as const };
    }),

    rubricVersions: staffProcedure.query(async () => {
      const db = await requireDatabase();
      const versions = await db.select().from(rubricVersions).orderBy(desc(rubricVersions.createdAt), desc(rubricVersions.version));
      return { versions, defaultCriteria: DEFAULT_RUBRIC };
    }),

    createRubricDraft: ownerProcedure.input(z.object({ version: versionSchema, criteria: criteriaSchema })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      const [existing] = await db.select({ version: rubricVersions.version }).from(rubricVersions).where(eq(rubricVersions.version, input.version)).limit(1);
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "That rubric version already exists." });
      try {
        await db.transaction(async tx => {
          await lockAuditChainState(tx);
          await tx.insert(rubricVersions).values({ version: input.version, criteria: input.criteria, createdBy: ctx.user.id });
          await appendAuditEvent(tx, auditValues({ actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "rubric_draft_created", details: { version: input.version } }));
        });
      } catch (error) {
        rethrowDuplicateAsConflict(error, "That rubric version already exists.");
      }
      return { version: input.version, status: "draft" as const };
    }),

    updateRubricDraft: ownerProcedure.input(z.object({ version: versionSchema, criteria: criteriaSchema })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      await db.transaction(async tx => {
        await lockAuditChainState(tx);
        const [draft] = await tx.select().from(rubricVersions).where(eq(rubricVersions.version, input.version)).limit(1).for("update");
        if (!draft || draft.status !== "draft") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Published or retired rubrics are immutable. Create a new draft." });
        await tx.update(rubricVersions).set({ criteria: input.criteria, updatedAt: new Date() })
          .where(and(eq(rubricVersions.version, input.version), eq(rubricVersions.status, "draft")));
        await appendAuditEvent(tx, auditValues({ actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "rubric_draft_updated", details: { version: input.version } }));
      });
      return { version: input.version, status: "draft" as const };
    }),

    publishRubric: ownerProcedure.input(z.object({ version: versionSchema })).mutation(async ({ ctx, input }) => {
      const db = await requireDatabase();
      await db.transaction(async tx => {
        // Serialize publish operations using the singleton audit chain lock
        // before mutating status rows so only one rubric version stays published.
        await lockAuditChainState(tx);
        const [draft] = await tx.select().from(rubricVersions).where(eq(rubricVersions.version, input.version)).limit(1).for("update");
        if (!draft || draft.status !== "draft") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a draft rubric version can be published." });
        await tx.update(rubricVersions).set({ status: "retired", updatedAt: new Date() }).where(eq(rubricVersions.status, "published"));
        await tx.update(rubricVersions).set({ status: "published", publishedBy: ctx.user.id, publishedAt: new Date(), updatedAt: new Date() }).where(eq(rubricVersions.version, input.version));
        await appendAuditEvent(tx, auditValues({ actorId: ctx.user.id, actorRole: ctx.portalRole, eventType: "rubric_version_published", details: { version: input.version } }));
      });
      return { version: input.version, status: "published" as const };
    }),
  }),
});
