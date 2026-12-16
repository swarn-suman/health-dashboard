"use client";

import { useEffect, useState } from "react";
import { signInWithGoogle } from "../../lib/auth";
import { useAuth } from "../../lib/auth-context";

function destinationFromQuery(): string {
  if (typeof window === "undefined") return "/dashboard/";
  const params = new URLSearchParams(window.location.search);
  const next = params.get("next");
  if (next && next.startsWith("/") && !next.startsWith("//")) {
    return next;
  }
  return "/dashboard/";
}

export default function LoginPage() {
  const { user, ready, sessionReady, sessionError, refreshing, refreshSession } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("error");
    if (fromQuery) setError(fromQuery);
  }, []);

  useEffect(() => {
    if (sessionError) setError(sessionError);
  }, [sessionError]);

  useEffect(() => {
    if (!ready || !user || error) return;
    if (sessionReady && !refreshing) {
      window.location.replace(destinationFromQuery());
      return;
    }
    if (!sessionReady && !refreshing) {
      void refreshSession().then((ok) => {
        if (ok) window.location.replace(destinationFromQuery());
      });
    }
  }, [ready, user, sessionReady, refreshing, error, refreshSession]);

  async function onGoogleSignIn() {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <main className="login-shell">
        <p className="brand">Family Health</p>
        <h1>Sign in</h1>
        <p className="muted">Private family access only. Use an authorized Google account.</p>

        {!ready ? <p className="muted">Loading…</p> : null}

        {ready && !user && !error ? (
          <button
            type="button"
            className="google-btn"
            disabled={busy}
            onClick={() => void onGoogleSignIn()}
          >
            <span className="google-g" aria-hidden />
            {busy ? "Opening Google…" : "Continue with Google"}
          </button>
        ) : null}

        {ready && user && !error ? <p className="muted">Checking access…</p> : null}

        {error ? (
          <>
            <p role="alert" className="warn">
              {error}
            </p>
            <button
              type="button"
              className="google-btn"
              disabled={busy}
              onClick={() => void onGoogleSignIn()}
            >
              <span className="google-g" aria-hidden />
              {busy ? "Opening Google…" : "Try another Google account"}
            </button>
          </>
        ) : null}
      </main>
    </div>
  );
}
