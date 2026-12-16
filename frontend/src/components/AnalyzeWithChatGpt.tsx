"use client";

import { useState } from "react";
import { useAuth } from "../lib/auth-context";
import { getChatGptAnalysisPrompt } from "../services/api";

export function AnalyzeWithChatGpt({
  patientId,
  memberName,
}: {
  patientId: string | null;
  memberName?: string | null;
}) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onAnalyze() {
    if (!user || !patientId) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const token = await user.getIdToken();
      const payload = await getChatGptAnalysisPrompt(token, patientId);
      await navigator.clipboard.writeText(payload.prompt);
      window.open(payload.chatgpt_url || "https://chatgpt.com/", "_blank", "noopener,noreferrer");
      setStatus(
        `Prompt copied for ${memberName || payload.patient_label}. Paste into ChatGPT (⌘/Ctrl+V). ${payload.disclaimer}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare ChatGPT prompt");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="chatgpt-heading">
      <h2 id="chatgpt-heading">Analyze with ChatGPT</h2>
      <p className="muted">
        Copies an observation-only prompt for {memberName || "this member"} and opens ChatGPT. Missing
        metrics stay unavailable — nothing is invented. Pasting into ChatGPT sends that text to OpenAI
        outside this app.
      </p>
      <div className="form-actions">
        <button type="button" className="cta" disabled={busy || !user || !patientId} onClick={() => void onAnalyze()}>
          {busy ? "Preparing…" : "Analyze with ChatGPT"}
        </button>
      </div>
      {status ? <p role="status">{status}</p> : null}
      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}
    </section>
  );
}
