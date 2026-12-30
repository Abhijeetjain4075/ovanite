import { describe, expect, it } from "vitest";
import { safeMailto } from "./safeUrl";

describe("safeMailto", () => {
  it("accepts a single plain email address", () => {
    expect(safeMailto("person@example.org")).toBe("mailto:person@example.org");
  });

  it("rejects delimiters, encodings, and invisible characters", () => {
    for (const bad of [
      "a@example.org,b@example.org",
      "a%0dbcc@example.org",
      "a/b@example.org",
      "a\\b@example.org",
      "a=b@example.org",
      "a\u202eb@example.org",
      "a@example.org?subject=hi",
    ]) {
      expect(safeMailto(bad), bad).toBeNull();
    }
  });
});
