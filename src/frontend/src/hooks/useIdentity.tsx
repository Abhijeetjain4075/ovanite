import {
  type InternetIdentityContext,
  InternetIdentityProvider,
  useInternetIdentity,
} from "@caffeineai/core-infrastructure";
import { useQueryClient } from "@tanstack/react-query";
import {
  Component,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

import { isBackendConfigured } from "@/lib/runtimeConfigStore";

/**
 * Identity capability gate.
 *
 * `InternetIdentityProvider` resolves the canister binding while it mounts and
 * writes `console.error("CANISTER_ID_BACKEND is not set")` when the deployment
 * has no canister. Sign-in is pointless without a backend to authorise against,
 * so the provider is only mounted when the runtime contract names one. Pages read
 * identity through `useIdentity`, which then yields a stable anonymous value.
 */
const ANONYMOUS: InternetIdentityContext = {
  identity: undefined,
  login: () => {},
  clear: () => {},
  loginStatus: "idle",
  isInitializing: false,
  isLoginIdle: true,
  isLoggingIn: false,
  isLoginSuccess: false,
  isLoginError: false,
  isAuthenticated: false,
};

const IdentityContext = createContext<InternetIdentityContext>(ANONYMOUS);

function ConnectedIdentityProvider({ children }: { children: ReactNode }) {
  const raw = useInternetIdentity();
  const queryClient = useQueryClient();
  const principalText = raw.identity?.getPrincipal().toText() ?? "anonymous";
  const previousPrincipal = useRef(principalText);

  useEffect(() => {
    if (previousPrincipal.current !== principalText) {
      previousPrincipal.current = principalText;
      queryClient.removeQueries({ queryKey: ["admin"] });
    }
  }, [principalText, queryClient]);

  const rawClear = raw.clear;
  const clear = useCallback(() => {
    queryClient.removeQueries({ queryKey: ["admin"] });
    rawClear?.();
  }, [queryClient, rawClear]);

  const value = useMemo<InternetIdentityContext>(
    () => ({
      identity: raw.identity,
      login: raw.login,
      clear,
      loginStatus: raw.loginStatus,
      isInitializing: raw.isInitializing,
      isLoginIdle: raw.isLoginIdle,
      isLoggingIn: raw.isLoggingIn,
      isLoginSuccess: raw.isLoginSuccess,
      isLoginError: raw.isLoginError,
      isAuthenticated: raw.isAuthenticated,
    }),
    [
      raw.identity,
      raw.login,
      clear,
      raw.loginStatus,
      raw.isInitializing,
      raw.isLoginIdle,
      raw.isLoggingIn,
      raw.isLoginSuccess,
      raw.isLoginError,
      raw.isAuthenticated,
    ],
  );

  return (
    <IdentityContext.Provider value={value}>
      {children}
    </IdentityContext.Provider>
  );
}

/** A backend that cannot initialise must not blank the site. */
class IdentityFailureBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    console.warn(
      "[identity] sign-in unavailable; continuing without authentication.",
      error,
    );
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <IdentityContext.Provider value={ANONYMOUS}>
          {this.props.children}
        </IdentityContext.Provider>
      );
    }
    return this.props.children;
  }
}

export function IdentityProvider({ children }: { children: ReactNode }) {
  if (!isBackendConfigured()) {
    return (
      <IdentityContext.Provider value={ANONYMOUS}>
        {children}
      </IdentityContext.Provider>
    );
  }
  return (
    <IdentityFailureBoundary>
      <InternetIdentityProvider>
        <ConnectedIdentityProvider>{children}</ConnectedIdentityProvider>
      </InternetIdentityProvider>
    </IdentityFailureBoundary>
  );
}

/** The identity context for this deployment, anonymous when unconfigured. */
export function useIdentity(): InternetIdentityContext {
  return useContext(IdentityContext);
}
