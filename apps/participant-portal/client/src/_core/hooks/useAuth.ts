import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { useCallback, useEffect, useMemo } from "react";

type UseAuthOptions = {
  redirectOnUnauthenticated?: boolean;
  redirectPath?: string;
};

function safeRelativePath(path: string | undefined): string | null {
  if (!path) return null;
  if (/[\x00-\x1f\x7f\s]/.test(path)) return null;
  if (!/^\/(?!\/|\\)/.test(path)) return null;
  if (typeof window !== "undefined") {
    try {
      const parsed = new URL(path, window.location.origin);
      if (parsed.origin !== window.location.origin) return null;
    } catch {
      return null;
    }
  }
  return path;
}

export function useAuth(options?: UseAuthOptions) {
  // Login is started via startLogin() in the effect below, only when we actually
  // navigate — never during render. startLogin() mints a one-time nonce + writes
  // the state cookie, so calling it per render would overwrite the cookie and
  // desync it from an in-flight login's `state`.
  const { redirectOnUnauthenticated = false, redirectPath } = options ?? {};
  const safeRedirectPath = safeRelativePath(redirectPath);
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();

  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: true,
  });

  const logoutMutation = trpc.auth.logout.useMutation();

  const logout = useCallback(async () => {
    let shouldClear = false;
    try {
      await logoutMutation.mutateAsync();
      shouldClear = true;
    } catch (error: unknown) {
      if (
        error instanceof TRPCClientError &&
        error.data?.code === "UNAUTHORIZED"
      ) {
        shouldClear = true;
      } else {
        throw error;
      }
    }
    if (shouldClear) {
      logoutMutation.reset();
      try {
        sessionStorage.removeItem("manus-cookie");
      } catch {}
      queryClient.clear();
      utils.auth.me.setData(undefined, null);
    }
  }, [logoutMutation, queryClient, utils]);

  const state = useMemo(() => ({
    user: meQuery.data ?? null,
    loading: meQuery.isLoading || logoutMutation.isPending,
    error: meQuery.error ?? logoutMutation.error ?? null,
    isAuthenticated: Boolean(meQuery.data),
  }), [
    meQuery.data,
    meQuery.error,
    meQuery.isLoading,
    logoutMutation.error,
    logoutMutation.isPending,
  ]);

  useEffect(() => {
    if (!redirectOnUnauthenticated) return;
    if (meQuery.isLoading || logoutMutation.isPending) return;
    if (state.user) return;
    if (typeof window === "undefined") return;
    if (safeRedirectPath && window.location.pathname === safeRedirectPath) return;

    // Navigate at this moment only. startLogin() mints the nonce + cookie itself.
    if (safeRedirectPath) {
      window.location.href = safeRedirectPath;
    } else {
      try {
        startLogin();
      } catch (loginError) {
        console.error("[Auth Redirect Error]", loginError);
      }
    }
  }, [
    redirectOnUnauthenticated,
    safeRedirectPath,
    logoutMutation.isPending,
    meQuery.isLoading,
    state.user,
  ]);

  return {
    ...state,
    refresh: () => meQuery.refetch(),
    logout,
  };
}
