"use client";

import { useEffect } from "react";
import { useAuth } from "../lib/auth-context";

export default function HomePage() {
  const { user, ready, sessionReady } = useAuth();

  useEffect(() => {
    if (!ready) return;
    if (user && sessionReady) {
      window.location.replace("/dashboard/");
      return;
    }
    if (!user) {
      window.location.replace("/login/");
    }
  }, [ready, user, sessionReady]);

  return (
    <div className="login-page">
      <main className="login-shell">
        <p className="brand">Family Health</p>
        <p className="muted">{!ready ? "Loading…" : "Opening…"}</p>
      </main>
    </div>
  );
}
