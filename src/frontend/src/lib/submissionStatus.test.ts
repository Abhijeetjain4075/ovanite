import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchSubmissionStatus } from "./intake";
import { setRuntimeConfig } from "./runtimeConfigStore";

const ORIGIN = "https://intake.example.test";
const REFERENCE = "11111111-1111-4111-8111-111111111111";

function response(status: number, body: unknown) {
  return {
    status,
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  setRuntimeConfig({});
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("fetchSubmissionStatus", () => {
  it("posts the reference and email without credentials and maps the result", async () => {
    setRuntimeConfig({ intake_api_origin: ORIGIN });
    const fetcher = vi.fn(async () =>
      response(200, {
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
            size: 2048,
            reviewStatus: "approved",
            reviewedAt: "2026-12-22T11:00:00.000Z",
            id: "must-not-be-mapped",
            objectKey: "must-not-be-mapped",
          },
        ],
      }),
    );

    const result = await fetchSubmissionStatus({
      reference: ` ${REFERENCE} `,
      email: " ada@example.test ",
      fetcher: fetcher as unknown as typeof fetch,
    });

    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`${ORIGIN}/api/intake/status`);
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      cache: "no-store",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      reference: REFERENCE,
      email: "ada@example.test",
    });
    expect(result).toEqual({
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
          size: 2048,
          reviewStatus: "approved",
          reviewedAt: "2026-12-22T11:00:00.000Z",
        },
      ],
    });
  });

  it("maps unknown records to not_found without revealing why", async () => {
    setRuntimeConfig({ intake_api_origin: ORIGIN });
    const fetcher = vi.fn(async () =>
      response(404, { ok: false, error: "not_found" }),
    );
    await expect(
      fetchSubmissionStatus({
        reference: REFERENCE,
        email: "someone@example.test",
        fetcher: fetcher as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      reason: "not_found",
    });
  });

  it("refuses to call anything when intake is not configured", async () => {
    setRuntimeConfig({});
    const fetcher = vi.fn();
    await expect(
      fetchSubmissionStatus({
        reference: REFERENCE,
        email: "ada@example.test",
        fetcher: fetcher as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      reason: "not_configured",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("surfaces rate limiting as a rate_limited error", async () => {
    setRuntimeConfig({ intake_api_origin: ORIGIN });
    const fetcher = vi.fn(async () =>
      response(429, { ok: false, error: "rate_limited" }),
    );
    await expect(
      fetchSubmissionStatus({
        reference: REFERENCE,
        email: "ada@example.test",
        fetcher: fetcher as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      reason: "rate_limited",
    });
  });
});
