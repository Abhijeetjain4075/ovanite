import { useActor } from "@caffeineai/core-infrastructure";
import {
  Component,
  type ReactNode,
  createContext,
  useContext,
  useMemo,
} from "react";

import { type Backend, createActor } from "@/backend";
import { isBackendConfigured } from "@/lib/runtimeConfigStore";

/**
 * Backend capability gate.
 *
 * `useActor` from the Caffeine SDK resolves `CANISTER_ID_BACKEND` inside its own
 * query and writes `console.error("CANISTER_ID_BACKEND is not set")` every time
 * it mounts. A deployment that intentionally runs without a canister therefore
 * produced that diagnostic on every page, which is noise in visitor consoles and
 * in browser-error telemetry.
 */
export type BackendActorState = {
  actor: Backend | null;
  isFetching: boolean;
};

const DISCONNECTED: BackendActorState = { actor: null, isFetching: false };

const BackendActorContext = createContext<BackendActorState>(DISCONNECTED);

function ConnectedBackendActorProvider({ children }: { children: ReactNode }) {
  const { actor, isFetching } = useActor(createActor);
  const resolvedActor = actor ?? null;
  const resolvedFetching = Boolean(isFetching);
  const value = useMemo<BackendActorState>(
    () => ({ actor: resolvedActor, isFetching: resolvedFetching }),
    [resolvedActor, resolvedFetching],
  );
  return (
    <BackendActorContext.Provider value={value}>
      {children}
    </BackendActorContext.Provider>
  );
}

/**
 * A configured backend that cannot initialise (missing identity provider,
 * corrupt build, SDK failure) must not blank the public site. The boundary drops
 * the subtree to the disconnected state and the marketing pages keep working.
 */
class ActorFailureBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    console.warn(
      "[backend] actor unavailable; continuing without backend features.",
      error,
    );
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <BackendActorContext.Provider value={DISCONNECTED}>
          {this.props.children}
        </BackendActorContext.Provider>
      );
    }
    return this.props.children;
  }
}

export function BackendActorProvider({ children }: { children: ReactNode }) {
  if (!isBackendConfigured()) {
    return (
      <BackendActorContext.Provider value={DISCONNECTED}>
        {children}
      </BackendActorContext.Provider>
    );
  }
  return (
    <ActorFailureBoundary>
      <ConnectedBackendActorProvider>{children}</ConnectedBackendActorProvider>
    </ActorFailureBoundary>
  );
}

/** The actor for this deployment, or a permanently disconnected state. */
export function useBackendActor(): BackendActorState {
  return useContext(BackendActorContext);
}
