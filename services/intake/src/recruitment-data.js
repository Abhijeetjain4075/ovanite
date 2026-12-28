/**
 * Recruitment domain constants, lifecycle rules, the baseline rubric and the
 * six seed vacancy drafts.
 *
 * Everything here is pure data or pure functions so the rules can be unit
 * tested without a database. The Worker and the admin console both read these
 * values; the server is always the authority on transitions and permissions.
 */

export const VACANCY_STATUSES = [
  "draft",
  "pending_approval",
  "published",
  "paused",
  "closed",
  "archived",
];

/** action -> { from: [allowed current statuses], to: next status, permission } */
export const VACANCY_TRANSITIONS = {
  submit: {
    from: ["draft", "pending_approval"],
    to: "pending_approval",
    permission: "vacancy:submit",
  },
  return_to_draft: {
    from: ["pending_approval"],
    to: "draft",
    permission: "vacancy:publish",
  },
  approve: {
    from: ["pending_approval"],
    to: "published",
    permission: "vacancy:publish",
  },
  pause: {
    from: ["published"],
    to: "paused",
    permission: "vacancy:publish",
  },
  resume: {
    from: ["paused"],
    to: "published",
    permission: "vacancy:publish",
  },
  close: {
    from: ["published", "paused"],
    to: "closed",
    permission: "vacancy:publish",
  },
  archive: {
    from: ["draft", "pending_approval", "published", "paused", "closed"],
    to: "archived",
    permission: "vacancy:publish",
  },
};

export const APPLICATION_STATUSES = [
  "submitted",
  "under_initial_review",
  "evidence_review",
  "assessment_invited",
  "assessment_in_progress",
  "assessment_submitted",
  "technical_review",
  "interview_scheduled",
  "interview_completed",
  "decision_pending",
  "offer",
  "hold",
  "declined",
  "withdrawn",
  "offer_accepted",
  "offer_declined",
  "onboarding_in_progress",
  "joined",
  "closed",
];

export const APPLICATION_TRANSITIONS = {
  submitted: ["under_initial_review", "withdrawn"],
  under_initial_review: ["evidence_review", "hold", "declined", "withdrawn"],
  evidence_review: ["assessment_invited", "hold", "declined", "withdrawn"],
  assessment_invited: ["assessment_in_progress", "hold", "declined", "withdrawn"],
  assessment_in_progress: ["assessment_submitted", "hold", "withdrawn"],
  assessment_submitted: ["technical_review", "withdrawn"],
  technical_review: ["interview_scheduled", "decision_pending", "hold", "declined", "withdrawn"],
  interview_scheduled: ["interview_completed", "hold", "declined", "withdrawn"],
  interview_completed: ["decision_pending", "hold", "declined", "withdrawn"],
  decision_pending: ["offer", "declined", "hold", "withdrawn"],
  hold: ["under_initial_review", "evidence_review", "technical_review", "decision_pending", "declined", "withdrawn"],
  offer: ["offer_accepted", "offer_declined", "withdrawn"],
  offer_accepted: ["onboarding_in_progress", "closed"],
  offer_declined: ["closed"],
  onboarding_in_progress: ["joined", "closed"],
  joined: ["closed"],
  declined: ["closed"],
  withdrawn: ["closed"],
  closed: [],
};

export const TERMINAL_STATUSES = new Set([
  "declined",
  "withdrawn",
  "offer_declined",
  "joined",
  "closed",
]);

/** Who may move an application into which status. */
export const TRANSITION_PERMISSIONS = {
  under_initial_review: "application:transition",
  evidence_review: "application:transition",
  assessment_invited: "application:transition",
  assessment_in_progress: "application:transition",
  assessment_submitted: "application:transition",
  technical_review: "application:transition",
  interview_scheduled: "application:transition",
  interview_completed: "application:transition",
  decision_pending: "application:transition",
  hold: "application:transition",
  declined: "application:decision",
  withdrawn: "application:transition",
  offer: "application:decision",
  offer_accepted: "application:decision",
  offer_declined: "application:decision",
  onboarding_in_progress: "application:decision",
  joined: "application:decision",
  closed: "application:transition",
};

export const STAGE_LABELS = {
  submitted: "Application received",
  under_initial_review: "Initial review",
  evidence_review: "Evidence review",
  assessment_invited: "Assessment invitation",
  assessment_in_progress: "Assessment in progress",
  assessment_submitted: "Assessment submitted",
  technical_review: "Technical review",
  interview_scheduled: "Interview scheduled",
  interview_completed: "Interview completed",
  decision_pending: "Decision pending",
  offer: "Offer",
  hold: "On hold",
  declined: "Not progressing",
  withdrawn: "Withdrawn",
  offer_accepted: "Offer accepted",
  offer_declined: "Offer declined",
  onboarding_in_progress: "Onboarding",
  joined: "Joined",
  closed: "Closed",
};

export const ASSESSMENT_ROUTES = ["existing_product", "controlled_build"];

export const RUN_STATUSES = [
  "invited",
  "in_progress",
  "submitted",
  "reviewing",
  "completed",
  "cancelled",
];

export const RUN_TRANSITIONS = {
  invited: ["in_progress", "submitted", "cancelled"],
  in_progress: ["submitted", "cancelled"],
  submitted: ["reviewing", "cancelled"],
  reviewing: ["completed"],
  completed: [],
  cancelled: [],
};

export const STAFF_ROLES = ["owner", "editor", "viewer"];

export const ROLE_PERMISSIONS = {
  owner: ["*"],
  editor: [
    "read",
    "vacancy:write",
    "vacancy:submit",
    "application:read",
    "application:transition",
    "assessment:write",
    "scorecard:write",
    "gate:write",
    "interview:write",
    "communication:write",
  ],
  viewer: ["read"],
};

export function permissionsFor(role) {
  return typeof role === "string" && Object.hasOwn(ROLE_PERMISSIONS, role)
    ? ROLE_PERMISSIONS[role]
    : [];
}

export function hasPermission(role, permission) {
  const list = permissionsFor(role);
  return list.includes("*") || list.includes(permission);
}

export const RATING_LABELS = {
  0: "Not demonstrated",
  1: "Poor",
  2: "Partial",
  3: "Competent",
  4: "Strong",
  5: "Exceptional",
};

export const DEFAULT_CRITERIA = [
  { key: "product_completeness", label: "Product completeness", weight: 15 },
  { key: "architecture_engineering", label: "Architecture and engineering", weight: 15 },
  { key: "security_privacy", label: "Security and privacy", weight: 15 },
  { key: "code_quality_maintainability", label: "Code quality and maintainability", weight: 15 },
  { key: "testing_reliability", label: "Testing and reliability", weight: 10 },
  { key: "deployment_operations", label: "Deployment and operations", weight: 10 },
  { key: "product_thinking_ux", label: "Product thinking and UX", weight: 10 },
  { key: "ownership_communication", label: "Ownership and communication", weight: 10 },
];

export const DEFAULT_BANDS = [
  { min: 85, label: "strong_evidence", description: "Strong evidence" },
  { min: 70, label: "potential", description: "Potential" },
  { min: 55, label: "evidence_gaps", description: "Evidence gaps" },
  { min: 0, label: "below_threshold", description: "Below the required assessment threshold" },
];

export const CRITICAL_GATE_CODES = [
  "unauthorised_data_access",
  "secret_exposure",
  "severe_security_weakness",
  "nonfunctional_primary_workflow",
  "fabricated_evidence",
  "misrepresented_ownership",
  "confidential_third_party_work",
];

export const GATE_STATUSES = ["open", "confirmed", "cleared", "dismissed"];

export const GATE_TRANSITIONS = {
  open: ["confirmed", "cleared", "dismissed"],
  confirmed: ["cleared", "dismissed"],
  cleared: ["open", "confirmed"],
  dismissed: ["open", "confirmed"],
};

export const ADJUDICATION_OUTCOMES = [
  "reviewed",
  "progress",
  "progress_with_conditions",
  "hold",
  "decline",
];

export const ADJUDICATION_PERMITTING_OUTCOMES = new Set([
  "progress",
  "progress_with_conditions",
]);

/** Which status changes produce a candidate-facing message. */
export const COMMUNICATION_TEMPLATES = {
  application_received: {
    subject: "Your Ovanite application was received",
    body: "We received your application. Its current stage and any assessment instructions are shown in your candidate status page.",
  },
  assessment_invitation: {
    subject: "Assessment invitation",
    body: "Ovanite has invited you to the next assessment stage. Open your candidate status page with your reference and email for the assessment instructions and deadline.",
  },
  interview_invitation: {
    subject: "Interview scheduled",
    body: "An interview has been scheduled for your application. Ovanite will share the confirmed details with you directly.",
  },
  offer: {
    subject: "Offer recorded for your application",
    body: "An offer has been recorded on your application. Ovanite will share the formal offer and its terms with you directly.",
  },
  rejection: {
    subject: "Application update",
    body: "Your application is not progressing further at this time. Thank you for the time you invested in applying.",
  },
  withdrawal_acknowledgement: {
    subject: "Withdrawal recorded",
    body: "Your withdrawal has been recorded and your application is now closed.",
  },
  application_closure: {
    subject: "Application closed",
    body: "Your application has been closed.",
  },
};

export const STATUS_COMMUNICATION = {
  submitted: "application_received",
  assessment_invited: "assessment_invitation",
  interview_scheduled: "interview_invitation",
  offer: "offer",
  declined: "rejection",
  withdrawn: "withdrawal_acknowledgement",
  closed: "application_closure",
};

const COMPENSATION_NOTE =
  "The existing Ovanite plan specifies Rs 50,000 per month for the relevant hiring opportunity. Which role it applies to is not yet confirmed in the repository, so it must be confirmed by an authorised owner before it is shown publicly.";

function vacancy(fields) {
  return {
    compensation_amount: 50000,
    compensation_currency: "INR",
    compensation_note: COMPENSATION_NOTE,
    compensation_confirmed: 0,
    employment_type: null,
    location: null,
    work_model: null,
    status: "draft",
    ...fields,
  };
}

/**
 * Six substantive vacancy records, seeded as drafts. Nothing is public until an
 * owner explicitly approves and publishes it. Compensation, employment type,
 * location and work model are deliberately left unconfirmed: the repository
 * does not establish them, so publishing them would be invented fact.
 */
export const SEED_VACANCIES = [
  vacancy({
    slug: "founding-technical-lead",
    code: "FTL",
    title: "Founding Technical Lead (CTO-track)",
    priority: 1,
    summary:
      "Own Ovanite's technical direction and personally engineer production software. A hands-on leadership role, not a management-only position.",
    role_purpose:
      "Own technical direction and engineering execution: architecture, standards, security, reliability and delivery, while writing real code.",
    responsibilities: [
      "Technical architecture and system design across products",
      "Engineering standards, code review and technical governance",
      "Backend, APIs, databases and integrations",
      "Application security and data protection",
      "Testing, release engineering and deployment",
      "Observability, reliability and operational risk",
      "Technical prioritisation and delivery accountability",
      "Mentoring and engineering leadership",
    ],
    required_skills: [
      "Production software engineering across frontend, backend and data",
      "System and API design, relational data modelling and migrations",
      "Server-side authorization, input validation and secure file handling",
      "Automated testing and release engineering",
      "Clear written technical communication",
    ],
    preferred_skills: [
      "Running a small engineering team or technical function",
      "Cloud deployment, observability and incident response",
      "Threat modelling and dependency/supply-chain security",
    ],
    evidence_expectations: [
      "A real product you substantially engineered, with a live or reproducible build",
      "Architecture explanation with the trade-offs you chose and why",
      "Tests, security notes and a candid list of known limitations",
      "A precise statement of your individual contribution",
    ],
    qualification_criteria: [
      "Demonstrates both technical leadership and the ability to personally ship working software",
      "Evidence is verifiable and ownership is disclosed honestly",
      "No unresolved critical security or integrity failure in the submitted work",
    ],
    assessment_expectations:
      "Route A (existing product) is preferred. Route B (bounded build) is available when no suitable existing product exists. Evaluated on the published 100-point rubric with independent human reviewers.",
  }),
  vacancy({
    slug: "founding-full-stack-product-engineer",
    code: "FSE",
    title: "Founding Full-Stack Product Engineer",
    priority: 2,
    summary:
      "Build complete software products and features end to end, from product requirement to tested, deployable application.",
    role_purpose:
      "Transform a product requirement into a functioning, tested and deployable application across the stack.",
    responsibilities: [
      "Frontend engineering with accessible, responsive interfaces",
      "Backend implementation and API development",
      "Database modelling and data integrity",
      "Authentication, authorization and application security",
      "Testing, debugging and release",
      "Deployment and operations",
      "Product workflow implementation",
      "Documentation and maintainability",
    ],
    required_skills: [
      "Modern frontend development and component/state design",
      "Backend APIs, validation and database modelling",
      "Authentication and server-side authorization",
      "Automated tests covering meaningful workflows",
      "Deployment and environment configuration",
    ],
    preferred_skills: [
      "TypeScript across client and server",
      "SQL schema design and migrations",
      "Accessibility and performance testing",
    ],
    evidence_expectations: [
      "A working end-to-end product with a live demo or one-command local setup",
      "Source access or an authorised inspection route",
      "README, schema, tests and deployment notes",
      "Known limitations and unresolved defects disclosed",
    ],
    qualification_criteria: [
      "Can show a complete user journey that actually works",
      "Can explain their own implementation and trade-offs",
      "Secure defaults: authorization enforced on the server, secrets kept out of source",
    ],
    assessment_expectations:
      "Route A (existing product) is preferred; Route B offers a bounded fictional product brief with explicit acceptance criteria. Human reviewers score the published rubric independently.",
  }),
  vacancy({
    slug: "backend-platform-engineer",
    code: "BPE",
    title: "Backend / Platform Engineer",
    priority: 3,
    summary:
      "Build reliable backend services, APIs and data models with strong integrity, security and observability.",
    role_purpose:
      "Own server-side services and platform foundations that other product work depends on.",
    responsibilities: [
      "Backend services and API architecture",
      "Database design, constraints and integrity",
      "Server-side business logic and validation",
      "Asynchronous processing and integrations where required",
      "Performance and reliability",
      "Error handling, logging and observability",
      "Security and access controls",
      "Testing and deployment",
    ],
    required_skills: [
      "API design and server-side implementation",
      "Relational schema design, indexes and transactions",
      "Authentication, authorization and abuse controls",
      "Integration and negative-path testing",
    ],
    preferred_skills: [
      "Edge or serverless runtimes",
      "Background jobs and retry/idempotency design",
      "Operational metrics and alerting",
    ],
    evidence_expectations: [
      "Backend service or platform component you built",
      "Schema, migrations and API contract",
      "Tests including authorization and failure paths",
      "Operational and recovery notes",
    ],
    qualification_criteria: [
      "Demonstrates data integrity and safe write operations",
      "Enforces authorization server-side",
      "Shows reproducible setup and tests",
    ],
    assessment_expectations:
      "Route A (existing product) or Route B (bounded build). Scoring emphasises architecture, security, data integrity, testing and operations.",
  }),
  vacancy({
    slug: "product-frontend-engineer",
    code: "PFE",
    title: "Product / Frontend Engineer",
    priority: 4,
    summary:
      "Build user-facing product experiences that are responsive, accessible, fast and reliable.",
    role_purpose:
      "Own the user-facing product surface: frontend architecture, interaction quality, accessibility and performance.",
    responsibilities: [
      "User-facing product development",
      "Frontend architecture and component design",
      "Responsive and accessible interfaces",
      "State management and API integration",
      "Performance measurement and improvement",
      "Frontend testing",
      "Product usability and workflow quality",
    ],
    required_skills: [
      "Modern component-based frontend engineering",
      "Semantic HTML, keyboard interaction and accessible design",
      "Client-side validation and error/loading/empty states",
      "Frontend testing",
    ],
    preferred_skills: [
      "Design systems and reusable primitives",
      "Web performance budgeting",
      "Type-safe API clients",
    ],
    evidence_expectations: [
      "A deployed or reproducible product interface",
      "Notes on accessibility and responsive behaviour",
      "Tests or other evidence of interaction quality",
      "Your specific contribution and trade-offs",
    ],
    qualification_criteria: [
      "Real workflows work end to end without placeholder controls",
      "Accessible keyboard use and clear system feedback",
      "Understands and can explain the product decisions made",
    ],
    assessment_expectations:
      "Route A (existing product) or Route B (bounded build). Scoring emphasises product completeness, code quality, product thinking/UX and testing.",
  }),
  vacancy({
    slug: "application-security-infrastructure-specialist",
    code: "SEC",
    title: "Application Security / Infrastructure Specialist",
    priority: 5,
    summary:
      "Harden applications and infrastructure: threat modelling, access control review, secure configuration and incident readiness.",
    role_purpose:
      "Reduce security and operational risk across Ovanite's products and infrastructure.",
    responsibilities: [
      "Application threat modelling",
      "Authentication and authorization reviews",
      "Secure application and infrastructure configuration",
      "Security testing and vulnerability remediation",
      "Secrets and access management",
      "Deployment security",
      "Monitoring and incident-readiness practices",
      "Supply-chain and dependency security",
    ],
    required_skills: [
      "Web application security fundamentals and OWASP risk classes",
      "Access control design and review",
      "Secure secrets handling and dependency/supply-chain practices",
      "Reproducible security testing",
    ],
    preferred_skills: [
      "Threat modelling facilitation",
      "Cloud/edge platform configuration",
      "Incident response playbooks",
    ],
    evidence_expectations: [
      "Security work you performed on a real system, with scope and authorization confirmed",
      "Findings, evidence and remediation outcomes",
      "Do not disclose confidential third-party material",
      "Your precise role in the work",
    ],
    qualification_criteria: [
      "Evidence is authorised and responsibly disclosed",
      "Demonstrates practical remediation, not only findings",
      "Integrity: no fabricated or misrepresented findings",
    ],
    assessment_expectations:
      "Route A (existing product or security work) or Route B (bounded build with security acceptance criteria). Independent human scoring with security critical gates.",
  }),
  vacancy({
    slug: "ai-ml-data-engineer",
    code: "AIM",
    title: "AI / ML / Data Engineer",
    priority: 6,
    summary:
      "Build AI, ML and data features with reproducible evaluation, privacy-aware handling and production reliability.",
    role_purpose:
      "Deliver AI/ML and data capability that is evaluated, privacy-respecting and reliable in production.",
    responsibilities: [
      "AI/ML feature development where required",
      "Model integration and inference workflows",
      "Data engineering and validation",
      "Evaluation and reproducible experimentation",
      "Model and system monitoring",
      "Privacy and responsible data handling",
      "Reliability and production integration",
    ],
    required_skills: [
      "Data pipelines, validation and reproducibility",
      "Model or inference integration in production systems",
      "Evaluation methodology and error analysis",
      "Privacy-aware data handling",
    ],
    preferred_skills: [
      "Monitoring data and model drift",
      "Cost/latency optimisation of inference",
      "Human-in-the-loop product design",
    ],
    evidence_expectations: [
      "A real AI/data feature or system you built",
      "Evaluation results and limitations",
      "Data handling and privacy notes",
      "What was AI-assisted and how you verified it",
    ],
    qualification_criteria: [
      "Evidence is reproducible and honestly bounded",
      "No automated decision-making over people without accountable human review",
      "Clear explanation of data use and limitations",
    ],
    assessment_expectations:
      "Route A (existing product) or Route B (bounded data/AI feature brief). Human review against the published rubric.",
  }),
];

export const SEED_TEMPLATES = [
  {
    key: "existing-product-v1",
    route: "existing_product",
    title: "Existing SaaS product assessment",
    version: 1,
    scope:
      "The candidate submits an existing product they built or substantially engineered. No new work is required for this route.",
    workflows: [
      "Provide a live demonstration URL or reproducible local deployment",
      "Provide source-code access or an authorised inspection route",
      "Provide README, architecture description, schema and tests",
      "Disclose contribution, dependencies, AI assistance and known limitations",
    ],
    acceptance_criteria: [
      "Main user journey works end to end",
      "Core functionality is implemented, not placeholders",
      "Validation and error states are handled",
      "Authorization is enforced server-side and user data is isolated",
    ],
    technical_expectations: [
      "Clear frontend, backend and data boundaries",
      "Maintainable code organisation and API contracts",
      "Database constraints, migrations and consistent state transitions",
    ],
    security_expectations: [
      "Authentication and authorization implemented correctly where required",
      "Inputs validated; secrets not in source",
      "No obvious exploitable security issue",
    ],
    required_artifacts: [
      "Live demonstration or reproducible local deployment",
      "Source-code access or authorised alternative review method",
      "README and setup instructions",
      "Architecture description and diagram",
      "Database schema and migrations, if applicable",
      "Test suite and execution evidence",
      "Security considerations",
      "Deployment documentation",
      "Product demonstration",
      "Dependency and third-party component disclosure",
      "Individual contribution statement",
      "Known limitations and unresolved defects",
    ],
    rules:
      "The candidate retains their pre-existing intellectual property. Ovanite's access is limited to evaluation and does not grant a right to deploy, sell, copy or incorporate the work without a separate written agreement. Do not submit confidential work or breach a previous employer's agreements.",
  },
  {
    key: "controlled-build-v1",
    route: "controlled_build",
    title: "Controlled SaaS build assessment",
    version: 1,
    scope:
      "Build a small, bounded, fictional product: a team request and task tracker for a small service business. A single team can sign in, create projects, add tasks with status and due date, assign a task to one member, and view a filtered list. Keep it deliberately small: one working end-to-end workflow is more valuable than a broad half-built platform.",
    workflows: [
      "Sign in and isolate each team's data",
      "Create, edit and close a project",
      "Create, assign, move and complete a task",
      "View and filter tasks by status and assignee",
      "Show validation errors and empty/loading states",
    ],
    acceptance_criteria: [
      "The main sign-in -> project -> task -> completion journey works end to end",
      "Business rules are coherent and validated on the server",
      "Users cannot read or change another team's data",
      "Errors and empty states are visible and truthful",
    ],
    technical_expectations: [
      "Reasonable frontend/backend/data separation",
      "SQL schema with constraints and migrations",
      "README with reproducible local setup",
    ],
    security_expectations: [
      "Server-side authorization on every protected operation",
      "Input validation and parameterized queries",
      "No secrets committed to source",
    ],
    required_artifacts: [
      "Live demonstration or reproducible local deployment",
      "Source-code access or authorised alternative review method",
      "README and setup instructions",
      "Architecture description and diagram",
      "Database schema and migrations",
      "Test suite and execution evidence",
      "Security considerations",
      "Deployment documentation",
      "Product demonstration",
      "Dependency and third-party component disclosure",
      "Individual contribution statement",
      "Known limitations and unresolved defects",
    ],
    rules:
      "This is a bounded, fictional exercise, not unpaid commercial development for Ovanite. The candidate retains the intellectual property they create unless a separate explicit written agreement states otherwise. Ovanite's access is limited to evaluation.",
  },
];
