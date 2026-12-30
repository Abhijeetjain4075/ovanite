import {
  index,
  int,
  json,
  longtext,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

/** Application users backing the existing Manus OAuth/session flow. */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  portalRole: mysqlEnum("portalRole", ["participant", "owner", "editor", "viewer"])
    .default("participant")
    .notNull(),
  sessionVersion: int("sessionVersion").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export const termsVersions = mysqlTable("terms_versions", {
  version: varchar("version", { length: 64 }).primaryKey(),
  status: mysqlEnum("status", ["draft", "published", "retired"]).default("draft").notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  content: longtext("content").notNull(),
  declarations: json("declarations").$type<string[]>().notNull(),
  createdBy: int("createdBy").notNull().references(() => users.id),
  publishedBy: int("publishedBy").references(() => users.id),
  publishedAt: timestamp("publishedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [index("terms_status_idx").on(table.status)]);

export const submissions = mysqlTable(
  "submissions",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    participantId: int("participantId").notNull().references(() => users.id),
    participantName: varchar("participantName", { length: 180 }),
    participantEmail: varchar("participantEmail", { length: 320 }),
    country: varchar("country", { length: 120 }),
    profileUrl: varchar("profileUrl", { length: 2048 }),
    projectName: varchar("projectName", { length: 180 }),
    shortDescription: varchar("shortDescription", { length: 500 }),
    problemSolved: text("problemSolved"),
    category: varchar("category", { length: 100 }),
    repositoryUrl: varchar("repositoryUrl", { length: 2048 }),
    repositoryKey: varchar("repositoryKey", { length: 512 }),
    liveUrl: varchar("liveUrl", { length: 2048 }),
    documentationUrl: varchar("documentationUrl", { length: 2048 }),
    demoVideoUrl: varchar("demoVideoUrl", { length: 2048 }),
    technologyStack: text("technologyStack"),
    projectStatus: varchar("projectStatus", { length: 60 }),
    draftData: json("draftData").$type<Record<string, string> | null>(),
    declarations: json("declarations").$type<Record<string, boolean> | null>(),
    termsVersion: varchar("termsVersion", { length: 64 }).references(() => termsVersions.version),
    termsAcceptedAt: timestamp("termsAcceptedAt"),
    status: mysqlEnum("status", [
      "draft",
      "submitted",
      "terms_accepted",
      "validation",
      "evaluation",
      "eligible",
      "not_eligible",
      "selected",
      "rejected",
      "withdrawn",
      "archived",
    ]).default("draft").notNull(),
    submittedAt: timestamp("submittedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("submissions_participant_idx").on(table.participantId, table.status),
    index("submissions_status_created_idx").on(table.status, table.createdAt),
    index("submissions_category_idx").on(table.category),
    // Note: migration 0006 replaces this index with a stored generated column
    // `activeRepositoryKey` (NULL when status = 'withdrawn') and unique index
    // `submissions_active_repository_key_uq` so withdrawn entries release the repo.
    uniqueIndex("submissions_repository_key_uq").on(table.repositoryKey),
  ],
);

export type Submission = typeof submissions.$inferSelect;
export type NewSubmission = typeof submissions.$inferInsert;

export const rubricVersions = mysqlTable("rubric_versions", {
  version: varchar("version", { length: 64 }).primaryKey(),
  status: mysqlEnum("status", ["draft", "published", "retired"]).default("draft").notNull(),
  criteria: json("criteria").$type<Array<{ id: string; label: string; description: string; weight: number }>>().notNull(),
  createdBy: int("createdBy").notNull().references(() => users.id),
  publishedBy: int("publishedBy").references(() => users.id),
  publishedAt: timestamp("publishedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [index("rubric_status_idx").on(table.status)]);

export const validationResults = mysqlTable(
  "validation_results",
  {
    id: int("id").autoincrement().primaryKey(),
    submissionId: varchar("submissionId", { length: 36 }).notNull().references(() => submissions.id),
    outcome: mysqlEnum("outcome", ["pass", "fail"]).notNull(),
    checks: json("checks").$type<Record<string, boolean>>().notNull(),
    notes: text("notes"),
    validatorId: int("validatorId").notNull().references(() => users.id),
    validatorRole: varchar("validatorRole", { length: 32 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("validation_submission_idx").on(table.submissionId, table.createdAt)],
);

export const evaluations = mysqlTable(
  "evaluations",
  {
    id: int("id").autoincrement().primaryKey(),
    submissionId: varchar("submissionId", { length: 36 }).notNull().references(() => submissions.id),
    evaluatorId: int("evaluatorId").notNull().references(() => users.id),
    evaluatorRole: varchar("evaluatorRole", { length: 32 }).notNull(),
    rubricVersion: varchar("rubricVersion", { length: 64 }).notNull().references(() => rubricVersions.version),
    scores: json("scores").$type<Record<string, number>>().notNull(),
    criterionNotes: json("criterionNotes").$type<Record<string, string>>().notNull(),
    notes: text("notes"),
    overallScore: int("overallScore").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("evaluation_submission_idx").on(table.submissionId, table.createdAt)],
);

export const decisions = mysqlTable(
  "decisions",
  {
    id: int("id").autoincrement().primaryKey(),
    submissionId: varchar("submissionId", { length: 36 }).notNull().references(() => submissions.id),
    decision: mysqlEnum("decision", ["eligible", "not_eligible", "selected", "rejected"]).notNull(),
    note: text("note"),
    decidedBy: int("decidedBy").notNull().references(() => users.id),
    decidedByRole: varchar("decidedByRole", { length: 32 }).notNull(),
    decidedAt: timestamp("decidedAt").defaultNow().notNull(),
  },
  table => [index("decision_submission_idx").on(table.submissionId, table.decidedAt)],
);

export const withdrawals = mysqlTable("withdrawals", {
  submissionId: varchar("submissionId", { length: 36 }).primaryKey().references(() => submissions.id),
  participantId: int("participantId").notNull().references(() => users.id),
  reason: varchar("reason", { length: 1000 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type AssessmentFindingSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
export type AssessmentGateStatus = "blocked" | "review" | "passed";
export type AssessmentRunReport = {
  sbom: {
    format: "CycloneDX";
    componentCount: number;
    sha256: string;
    fileName: "candidate.sbom.cdx.json";
  };
  summary: {
    totalFindings: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    unknown: number;
    vulnerabilities: number;
    secrets: number;
    misconfigurations: number;
    licenses: number;
    gateStatus: AssessmentGateStatus;
    truncated: boolean;
  };
  findings: Array<{
    tool: string;
    type: "vulnerability" | "secret" | "misconfiguration" | "license" | "other";
    severity: AssessmentFindingSeverity;
    ruleId: string;
    title: string;
    message: string;
    path: string;
    line?: number;
    packageName?: string;
    installedVersion?: string;
    fixedVersion?: string;
    referenceUrl?: string;
  }>;
};

export const automatedAssessmentRuns = mysqlTable(
  "automated_assessment_runs",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    submissionId: varchar("submissionId", { length: 36 }).notNull().references(() => submissions.id),
    requestedBy: int("requestedBy").notNull().references(() => users.id),
    requestedRole: varchar("requestedRole", { length: 32 }).notNull(),
    sourceRepository: varchar("sourceRepository", { length: 256 }).notNull(),
    sourceBranch: varchar("sourceBranch", { length: 255 }).notNull(),
    sourceSha: varchar("sourceSha", { length: 40 }).notNull(),
    pipelineVersion: varchar("pipelineVersion", { length: 32 }).notNull().default("static-v1"),
    status: mysqlEnum("status", ["queued", "dispatched", "running", "completed", "failed", "cancelled"])
      .notNull().default("queued"),
    workflowRunId: varchar("workflowRunId", { length: 32 }),
    workflowUrl: varchar("workflowUrl", { length: 2048 }),
    report: json("report").$type<AssessmentRunReport | null>(),
    errorCode: varchar("errorCode", { length: 80 }),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("assessment_submission_created_idx").on(table.submissionId, table.createdAt),
    index("assessment_status_created_idx").on(table.status, table.createdAt),
    index("assessment_source_commit_idx").on(table.sourceRepository, table.sourceSha),
    index("assessment_requester_created_idx").on(table.requestedBy, table.createdAt),
  ],
);

/** Append-only record of lifecycle, review, terms, and configuration actions. */
export const portalAuditEvents = mysqlTable(
  "portal_audit_events",
  {
    id: int("id").autoincrement().primaryKey(),
    submissionId: varchar("submissionId", { length: 36 }).references(() => submissions.id),
    actorId: int("actorId").references(() => users.id),
    actorRole: varchar("actorRole", { length: 32 }).notNull(),
    eventType: varchar("eventType", { length: 80 }).notNull(),
    fromStatus: varchar("fromStatus", { length: 32 }),
    toStatus: varchar("toStatus", { length: 32 }),
    details: json("details").$type<Record<string, unknown> | null>(),
    // Hash chain: each row commits to every row before it, so editing or
    // deleting history is detectable. Null on rows written before the chain.
    prevHash: varchar("prevHash", { length: 64 }),
    hash: varchar("hash", { length: 64 }),
    hashVersion: int("hashVersion").notNull().default(1),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("audit_submission_idx").on(table.submissionId, table.createdAt),
    index("audit_actor_idx").on(table.actorId, table.createdAt),
    index("audit_hash_idx").on(table.hash),
  ],
);


/**
 * Singleton row locked by every audit append. Locking the tail event is not
 * sufficient when the log is empty: two first writers could otherwise both
 * append a genesis record. This row serializes both initial and later writers.
 */
export const portalAuditChainState = mysqlTable("portal_audit_chain_state", {
  id: int("id").primaryKey(),
  tipHash: varchar("tipHash", { length: 64 }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
