import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

import SubmissionStatus from "@/pages/SubmissionStatus";

const REFERENCE = "11111111-1111-4111-8111-111111111111";

describe("Submission status page", () => {
  beforeEach(() => {
    useActorMock.mockReset();
    setRuntimeConfig({ intake_api_origin: "https://intake.example.test" });
  });

  afterEach(() => {
    setRuntimeConfig({});
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the submission and per-file review decisions", async () => {
    const fetchMock = vi.fn(async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        ok: true,
        reference: REFERENCE,
        kind: "participant",
        project: "Analytical Engine",
        status: "prototype",
        createdAt: "2026-12-22T10:00:00.000Z",
        reviewStatus: "approved",
        reviewedAt: "2026-12-22T11:00:00.000Z",
        files: [
          {
            name: "engine.zip",
            size: 4096,
            reviewStatus: "approved",
            reviewedAt: "2026-12-22T11:00:00.000Z",
          },
          {
            name: "notes.txt",
            size: 12,
            reviewStatus: "rejected",
            reviewedAt: "2026-12-22T11:00:00.000Z",
          },
        ],
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(<SubmissionStatus />, {
      route: "/participants/status",
    });

    await userEvent.type(screen.getByLabelText("Reference"), REFERENCE);
    await userEvent.type(
      screen.getByLabelText("Email you used"),
      "ada@example.test",
    );
    await userEvent.click(screen.getByRole("button", { name: "Check status" }));

    expect(
      await screen.findByRole("heading", { name: "Analytical Engine" }),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("submission_status.submission_badge"),
    ).toHaveTextContent("Approved");
    expect(
      screen.getByTestId("submission_status.file_badge.1"),
    ).toHaveTextContent("Approved");
    expect(
      screen.getByTestId("submission_status.file_badge.2"),
    ).toHaveTextContent("Rejected");
    expect(screen.getByText("engine.zip")).toBeInTheDocument();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
  });

  it("shows the same message for a wrong email or unknown reference", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 404,
        ok: false,
        json: async () => ({ ok: false, error: "not_found" }),
      })),
    );

    renderWithProviders(<SubmissionStatus />, {
      route: "/participants/status",
    });

    await userEvent.type(screen.getByLabelText("Reference"), REFERENCE);
    await userEvent.type(
      screen.getByLabelText("Email you used"),
      "someone@example.test",
    );
    await userEvent.click(screen.getByRole("button", { name: "Check status" }));

    expect(
      await screen.findByText(
        "We could not find a submission with that reference and email.",
      ),
    ).toBeInTheDocument();
  });
});
