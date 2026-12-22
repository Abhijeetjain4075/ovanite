import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchApplicationStatus,
  fetchVacancies,
  fetchVacancy,
  isCareersOpen,
  submitApplication,
} from "./careers";
import { IntakeError } from "./intake";
import { setRuntimeConfig } from "./runtimeConfigStore";

const ORIGIN = "https://intake.example.test";

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function configure() {
  setRuntimeConfig({ intake_api_origin: ORIGIN });
}

const PAYLOAD = {
  vacancySlug: "founding-full-stack-product-engineer",
  fullName: "Ada Lovelace",
  email: "ada@example.test",
  projectDescription: "A complete task tracker with authentication and tests.",
  contribution: "I designed and built the whole application.",
  technicalExplanation: "TypeScript frontend and Node API with SQL tests.",
  consent: true,
};

const VACANCY = {
  slug: "founding-full-stack-product-engineer",
  title: "Founding Full-Stack Product Engineer",
  summary: "Build complete products end to end.",
  rolePurpose: "Own product engineering.",
  responsibilities: ["Frontend"],
  requiredSkills: ["TypeScript"],
  preferredSkills: [],
  evidenceExpectations: ["A working product"],
  qualificationCriteria: ["Ships working software"],
  assessmentExpectations: "Route A is preferred.",
  compensation: null,
  employmentType: null,
  location: null,
  workModel: null,
  publishedAt: "2026-12-22T10:00:00.000Z",
};

afterEach(() => {
  setRuntimeConfig({});
  vi.restoreAllMocks();
});

describe("careers client", () => {
  it("is closed without a configured HTTPS origin", () => {
    expect(isCareersOpen()).toBe(false);
    configure();
    expect(isCareersOpen()).toBe(true);
  });

  it("lists only the vacancies the service returns", async () => {
    configure();
    const fetcher = vi.fn(async () =>
      jsonResponse(200, { ok: true, count: 1, vacancies: [VACANCY] }),
    );
    const vacancies = await fetchVacancies({
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(vacancies).toHaveLength(1);
    expect(vacancies[0]?.compensation).toBeNull();
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`${ORIGIN}/api/careers/vacancies`);
    expect(init).toMatchObject({ method: "GET", credentials: "omit" });
  });

  it("maps a 404 vacancy detail to not_found and hides drafts", async () => {
    configure();
    const error = await fetchVacancy({
      slug: "founding-technical-lead",
      fetcher: (async () =>
        jsonResponse(404, {
          ok: false,
          error: "not_found",
        })) as unknown as typeof fetch,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IntakeError);
    expect((error as IntakeError).reason).toBe("not_found");
  });

  it("submits JSON and reports a stored reference", async () => {
    configure();
    const fetcher = vi.fn(async () =>
      jsonResponse(201, {
        ok: true,
        status: "received",
        reference: "OVA-2026-FSE-ABCDEFGH",
        vacancy: { slug: VACANCY.slug, title: VACANCY.title },
        attachments: [{ name: "resume.pdf", size: 1200 }],
      }),
    );
    const outcome = await submitApplication(PAYLOAD, {
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(outcome.status).toBe("received");
    if (outcome.status === "received") {
      expect(outcome.reference).toBe("OVA-2026-FSE-ABCDEFGH");
      expect(outcome.attachments?.[0]?.name).toBe("resume.pdf");
    }
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`${ORIGIN}/api/careers/applications`);
    expect(JSON.parse(String(init.body))).toMatchObject({
      vacancySlug: VACANCY.slug,
    });
  });

  it("surfaces field errors and duplicate outcomes distinctly", async () => {
    configure();
    const invalid = await submitApplication(PAYLOAD, {
      fetcher: (async () =>
        jsonResponse(400, {
          ok: false,
          error: "invalid",
          fields: { email: "Enter a valid email address." },
        })) as unknown as typeof fetch,
    }).catch((caught: unknown) => caught);
    expect((invalid as IntakeError).reason).toBe("invalid");
    expect((invalid as IntakeError).fields.email).toMatch(/valid email/);

    const duplicate = await submitApplication(PAYLOAD, {
      fetcher: (async () =>
        jsonResponse(200, {
          ok: true,
          status: "duplicate",
          reference: "OVA-2026-FSE-ABCDEFGH",
        })) as unknown as typeof fetch,
    });
    expect(duplicate).toEqual({
      status: "duplicate",
      reference: "OVA-2026-FSE-ABCDEFGH",
    });
  });

  it("reads the candidate's own status and maps not_found", async () => {
    configure();
    const status = await fetchApplicationStatus({
      reference: "OVA-2026-FSE-ABCDEFGH",
      email: "ada@example.test",
      fetcher: (async () =>
        jsonResponse(200, {
          ok: true,
          reference: "OVA-2026-FSE-ABCDEFGH",
          vacancy: { slug: VACANCY.slug, title: VACANCY.title },
          status: "assessment_invited",
          stageLabel: "Assessment invitation",
          createdAt: "2026-12-22T10:00:00.000Z",
          updatedAt: "2026-12-22T11:00:00.000Z",
          assessment: {
            route: "existing_product",
            status: "invited",
            dueAt: null,
            invitedAt: "2026-12-22T11:00:00.000Z",
            submittedAt: null,
            title: "Existing SaaS product assessment",
            scope: "Submit an existing product.",
            workflows: ["Provide a live demo"],
            acceptanceCriteria: [],
            technicalExpectations: [],
            securityExpectations: [],
            requiredArtifacts: [],
            rules: "Candidate keeps IP.",
          },
          events: [
            {
              action: "submitted",
              toStatus: "submitted",
              stageLabel: "Application received",
              createdAt: "2026-12-22T10:00:00.000Z",
            },
          ],
          messages: [],
          attachments: [],
        })) as unknown as typeof fetch,
    });
    expect(status.stageLabel).toBe("Assessment invitation");
    expect(status.assessment?.route).toBe("existing_product");

    const missing = await fetchApplicationStatus({
      reference: "OVA-2026-FSE-ABCDEFGH",
      email: "wrong@example.test",
      fetcher: (async () =>
        jsonResponse(404, {
          ok: false,
          error: "not_found",
        })) as unknown as typeof fetch,
    }).catch((caught: unknown) => caught);
    expect((missing as IntakeError).reason).toBe("not_found");
  });
});
