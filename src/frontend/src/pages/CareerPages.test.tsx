import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setRuntimeConfig } from "@/lib/runtimeConfigStore";
import { renderWithProviders } from "@/test/utils";

const { useActorMock } = vi.hoisted(() => ({ useActorMock: vi.fn() }));

vi.mock("@caffeineai/core-infrastructure", () => ({
  InternetIdentityProvider: ({ children }: { children: unknown }) => children,
  useActor: useActorMock,
  useInternetIdentity: () => ({
    isAuthenticated: false,
    login: vi.fn(),
    isLoggingIn: false,
  }),
}));

vi.mock("@/backend", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/backend")>();
  return { ...actual, createActor: vi.fn() };
});

import CareerApply from "@/pages/CareerApply";
import CareerRole from "@/pages/CareerRole";
import CareerStatus from "@/pages/CareerStatus";
import Careers from "@/pages/Careers";

const ORIGIN = "https://intake.example.test";

const VACANCY = {
  slug: "founding-full-stack-product-engineer",
  title: "Founding Full-Stack Product Engineer",
  summary: "Build complete software products end to end.",
  rolePurpose: "Transform a product requirement into a working application.",
  responsibilities: ["Frontend engineering", "Backend implementation"],
  requiredSkills: ["TypeScript", "SQL"],
  preferredSkills: [],
  evidenceExpectations: ["A working end-to-end product"],
  qualificationCriteria: ["Can show a complete user journey"],
  assessmentExpectations:
    "Route A is preferred; human reviewers score the rubric.",
  compensation: null,
  employmentType: null,
  location: null,
  workModel: null,
  publishedAt: "2026-12-22T10:00:00.000Z",
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("careers pages", () => {
  beforeEach(() => {
    useActorMock.mockReset();
    setRuntimeConfig({ intake_api_origin: ORIGIN });
  });

  afterEach(() => {
    setRuntimeConfig({});
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a truthful empty state when no vacancy is published", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, { ok: true, count: 0, vacancies: [] }),
      ),
    );
    renderWithProviders(<Careers />, { route: "/careers" });
    expect(
      await screen.findByText(/No vacancies are open right now/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Build something real. Then show us."),
    ).toBeInTheDocument();
  });

  it("lists published vacancies and links to the role page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, { ok: true, count: 1, vacancies: [VACANCY] }),
      ),
    );
    renderWithProviders(<Careers />, { route: "/careers" });
    const link = await screen.findByRole("link", {
      name: VACANCY.title,
    });
    expect(link).toHaveAttribute(
      "href",
      "/careers/founding-full-stack-product-engineer",
    );
  });

  it("renders a published role without inventing compensation or terms", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { ok: true, vacancy: VACANCY })),
    );
    renderWithProviders(
      <Routes>
        <Route path="/careers/:slug" element={<CareerRole />} />
      </Routes>,
      { route: "/careers/founding-full-stack-product-engineer" },
    );
    expect(
      await screen.findByRole("heading", { name: VACANCY.title }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Not yet confirmed for public display."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Apply for this role" }),
    ).toHaveAttribute(
      "href",
      "/careers/founding-full-stack-product-engineer/apply",
    );
  });

  it("shows a not-open state for a draft or unknown vacancy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(404, { ok: false, error: "not_found" })),
    );
    renderWithProviders(
      <Routes>
        <Route path="/careers/:slug" element={<CareerRole />} />
      </Routes>,
      { route: "/careers/founding-technical-lead" },
    );
    expect(
      await screen.findByRole("heading", { name: "This vacancy is not open." }),
    ).toBeInTheDocument();
  });

  it("submits an application and shows the reference", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (
        url.endsWith(
          "/api/careers/vacancies/founding-full-stack-product-engineer",
        )
      ) {
        return jsonResponse(200, { ok: true, vacancy: VACANCY });
      }
      return jsonResponse(201, {
        ok: true,
        status: "received",
        reference: "OVA-2026-FSE-ABCDEFGH",
        vacancy: { slug: VACANCY.slug, title: VACANCY.title },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(
      <Routes>
        <Route path="/careers/:slug/apply" element={<CareerApply />} />
      </Routes>,
      { route: "/careers/founding-full-stack-product-engineer/apply" },
    );

    await screen.findByRole("heading", {
      name: `Apply for ${VACANCY.title}.`,
    });
    await userEvent.type(screen.getByLabelText("Full name"), "Ada Lovelace");
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.test");
    await userEvent.type(
      screen.getByLabelText("Technical project description"),
      "A complete task tracker with authentication, teams, tasks and tests.",
    );
    await userEvent.type(
      screen.getByLabelText("Your precise contribution"),
      "I designed and built the whole application.",
    );
    await userEvent.type(
      screen.getByLabelText("Technical explanation"),
      "TypeScript frontend, Node API, SQL schema and tests.",
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: /privacy notice/i }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Submit application" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Application received." }),
    ).toBeInTheDocument();
    expect(screen.getByText(/OVA-2026-FSE-ABCDEFGH/)).toBeInTheDocument();
  });

  it("shows the candidate's stage and assessment instructions after a matching lookup", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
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
            scope: "Submit an existing product you built.",
            workflows: ["Provide a live demo"],
            acceptanceCriteria: [],
            technicalExpectations: [],
            securityExpectations: [],
            requiredArtifacts: [],
            rules: "The candidate retains their intellectual property.",
          },
          events: [],
          messages: [
            {
              subject: "Assessment invitation",
              body: "Open your candidate status page for instructions.",
              createdAt: "2026-12-22T11:00:00.000Z",
            },
          ],
          attachments: [],
        }),
      ),
    );
    renderWithProviders(<CareerStatus />, { route: "/careers/status" });
    await userEvent.type(
      screen.getByLabelText("Application reference"),
      "OVA-2026-FSE-ABCDEFGH",
    );
    await userEvent.type(
      screen.getByLabelText("Email you applied with"),
      "ada@example.test",
    );
    await userEvent.click(screen.getByRole("button", { name: "Check status" }));
    expect(
      await screen.findByText("Existing SaaS product assessment"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Submit an existing product you built."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The candidate retains their intellectual property."),
    ).toBeInTheDocument();
  });
});
