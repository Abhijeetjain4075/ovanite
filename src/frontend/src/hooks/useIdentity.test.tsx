import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { BackendActorProvider, useBackendActor } from "@/hooks/useBackendActor";
import { IdentityProvider, useIdentity } from "@/hooks/useIdentity";
import { setRuntimeConfig } from "@/lib/runtimeConfigStore";

function Probe() {
  const identity = useIdentity();
  const backend = useBackendActor();
  return (
    <div>
      <span data-ocid="identity-status">{identity.loginStatus}</span>
      <span data-ocid="identity-auth">{String(identity.isAuthenticated)}</span>
      <span data-ocid="backend-fetching">{String(backend.isFetching)}</span>
    </div>
  );
}

describe("IdentityProvider + BackendActorProvider integration (no mocks)", () => {
  afterEach(() => {
    setRuntimeConfig({});
  });

  it("mounts real InternetIdentityProvider without throwing when backend is configured", async () => {
    setRuntimeConfig({
      backend_host: "https://icp-api.io",
      backend_canister_id: "rrkah-fqaaa-aaaaa-aaaaq-cai",
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <IdentityProvider>
          <BackendActorProvider>
            <Probe />
          </BackendActorProvider>
        </IdentityProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("identity-status")).toHaveTextContent(
        /idle|initializing|loginError|success/,
      );
    });
    expect(screen.getByTestId("identity-auth")).toHaveTextContent("false");
  });

  it("stays anonymous without mounting provider when backend is unconfigured", () => {
    setRuntimeConfig({
      backend_host: "undefined",
      backend_canister_id: "undefined",
    });
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <IdentityProvider>
          <BackendActorProvider>
            <Probe />
          </BackendActorProvider>
        </IdentityProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("identity-status")).toHaveTextContent("idle");
    expect(screen.getByTestId("identity-auth")).toHaveTextContent("false");
    expect(screen.getByTestId("backend-fetching")).toHaveTextContent("false");
  });
});
