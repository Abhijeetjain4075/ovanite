import { afterEach, describe, expect, it } from "vitest";

import {
  getRuntimeConfig,
  intakeApiOrigin,
  isBackendConfigured,
  setRuntimeConfig,
} from "./runtimeConfigStore";

afterEach(() => {
  setRuntimeConfig({});
});

describe("isBackendConfigured", () => {
  it("is false for every unconfigured or missing-host shape", () => {
    for (const value of [
      undefined,
      "undefined",
      "",
      "   ",
      "not-a-principal",
      "RYJL3-TYAAA-AAAAA-AAABA-CAI",
    ]) {
      setRuntimeConfig(
        value === undefined
          ? { backend_host: "https://icp-api.io" }
          : {
              backend_host: "https://icp-api.io",
              backend_canister_id: value,
            },
      );
      expect(isBackendConfigured(), String(value)).toBe(false);
    }

    setRuntimeConfig({ backend_canister_id: "ryjl3-tyaaa-aaaaa-aaaba-cai" });
    expect(isBackendConfigured()).toBe(false);

    setRuntimeConfig({
      backend_host: "http://icp-api.io",
      backend_canister_id: "ryjl3-tyaaa-aaaaa-aaaba-cai",
    });
    expect(isBackendConfigured()).toBe(false);

    setRuntimeConfig({
      backend_host: "https://icp-api.io/api",
      backend_canister_id: "ryjl3-tyaaa-aaaaa-aaaba-cai",
    });
    expect(isBackendConfigured()).toBe(false);
  });

  it("is true only for a canonical canister principal with a valid HTTPS origin backend host", () => {
    setRuntimeConfig({
      backend_host: "https://icp-api.io",
      backend_canister_id: "ryjl3-tyaaa-aaaaa-aaaba-cai",
    });
    expect(isBackendConfigured()).toBe(true);
  });
});

describe("intakeApiOrigin", () => {
  it("returns an HTTPS origin or null", () => {
    setRuntimeConfig({
      intake_api_origin: "https://intake.example.test",
    });
    expect(intakeApiOrigin()).toBe("https://intake.example.test");

    setRuntimeConfig({ intake_api_origin: "http://intake.example.test" });
    expect(intakeApiOrigin()).toBeNull();

    setRuntimeConfig({});
    expect(intakeApiOrigin()).toBeNull();
    expect(getRuntimeConfig()).toEqual({});
  });
});
