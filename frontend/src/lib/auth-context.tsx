"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { User } from "firebase/auth";
import { ensureSession, signOutUser, watchAuth } from "./auth";

type AuthContextValue = {
  user: User | null;
  ready: boolean;
  sessionReady: boolean;
  sessionError: string | null;
  refreshing: boolean;
  refreshSession: () => Promise<boolean>;
  signOutAndRedirect: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const SESSION_FLAG = "fhm.sessionOk";

function clearSessionFlag() {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(SESSION_FLAG);
}

function markSessionOk() {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(SESSION_FLAG, "1");
}

function hasSessionFlag() {
  if (typeof window === "undefined") return false;
  return window.sessionStorage.getItem(SESSION_FLAG) === "1";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    return watchAuth((next) => {
      setUser(next);
      setReady(true);
      if (!next) {
        clearSessionFlag();
        setSessionReady(false);
        setSessionError(null);
      }
    });
  }, []);

  const refreshSession = useCallback(async (): Promise<boolean> => {
    const current = user;
    if (!current) {
      setSessionReady(false);
      return false;
    }
    setRefreshing(true);
    setSessionError(null);
    try {
      const token = await current.getIdToken();
      const session = await ensureSession(token);
      if (session.needs_token_refresh) {
        await current.getIdToken(true);
      }
      if (!session.authorized) {
        throw new Error(session.message || "Not authorized");
      }
      markSessionOk();
      setSessionReady(true);
      return true;
    } catch (err) {
      clearSessionFlag();
      setSessionReady(false);
      const message = err instanceof Error ? err.message : "Access denied";
      setSessionError(message);
      try {
        await signOutUser();
      } catch {
        /* ignore */
      }
      return false;
    } finally {
      setRefreshing(false);
    }
  }, [user]);

  // Verify allowlist/session once per browser tab after Firebase auth resolves.
  useEffect(() => {
    if (!ready || !user) return;
    if (hasSessionFlag()) {
      setSessionReady(true);
      return;
    }
    void refreshSession();
  }, [ready, user, refreshSession]);

  const signOutAndRedirect = useCallback(async () => {
    clearSessionFlag();
    setSessionReady(false);
    await signOutUser();
    window.location.replace("/login/");
  }, []);

  const value = useMemo(
    () => ({
      user,
      ready,
      sessionReady,
      sessionError,
      refreshing,
      refreshSession,
      signOutAndRedirect,
    }),
    [user, ready, sessionReady, sessionError, refreshing, refreshSession, signOutAndRedirect],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}

/** Protect authenticated app pages. Redirects to /login/ when unsigned or rejected. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready, sessionReady, sessionError, refreshing } = useAuth();

  useEffect(() => {
    if (!ready) return;
    if (!user) {
      const next = `${window.location.pathname}${window.location.search}`;
      const q = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
      window.location.replace(`/login/${q}`);
    }
  }, [ready, user]);

  useEffect(() => {
    if (!ready || !user || refreshing) return;
    if (sessionError) {
      window.location.replace(`/login/?error=${encodeURIComponent(sessionError)}`);
    }
  }, [ready, user, sessionError, refreshing]);

  if (!ready || !user) {
    return (
      <div className="login-page">
        <main className="login-shell">
          <p className="brand">Family Health</p>
          <p className="muted">Checking sign-in…</p>
        </main>
      </div>
    );
  }

  if (!sessionReady || refreshing) {
    return (
      <div className="login-page">
        <main className="login-shell">
          <p className="brand">Family Health</p>
          <p className="muted">Verifying access…</p>
        </main>
      </div>
    );
  }

  return <>{children}</>;
}
