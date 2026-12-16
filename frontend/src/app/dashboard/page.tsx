"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AnalyzeWithChatGpt } from "../../components/AnalyzeWithChatGpt";
import { AppShell } from "../../components/AppShell";
import { MetricTile } from "../../components/MetricTile";
import { PatientSwitcher } from "../../components/PatientSwitcher";
import { useAuth } from "../../lib/auth-context";
import { loadPatientHomeDirect } from "../../lib/direct-reads";
import { loadFamilyPatients, setStoredPatientId } from "../../lib/patients";
import {
  getGoogleHealthConnectionStatus,
  getMeasurementSummary,
  syncAllGoogleHealth,
  syncGoogleHealth,
  type GoogleHealthSettingsStatus,
  type MeasurementSummary,
  type PatientProfile,
} from "../../services/api";

export default function DashboardPage() {
  const { user, sessionReady } = useAuth();
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<GoogleHealthSettingsStatus | null>(null);
  const [summary, setSummary] = useState<MeasurementSummary | null>(null);
  const [syncDetail, setSyncDetail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPatientData = useCallback(
    async (patientId: string) => {
      if (!user || !patientId) return;
      const token = await user.getIdToken();
      // Firestore first (rules-protected, no VM involved); the API is the fallback.
      let direct: Awaited<ReturnType<typeof loadPatientHomeDirect>> = null;
      try {
        direct = await loadPatientHomeDirect(patientId);
      } catch {
        direct = null;
      }
      if (direct?.summary) {
        setSyncStatus(direct.status);
        setSummary(direct.summary);
        return;
      }
      // Load independently so a slow summary does not hide sync status.
      const [statusResult, metricsResult] = await Promise.allSettled([
        direct ? Promise.resolve(direct.status) : getGoogleHealthConnectionStatus(token, patientId),
        getMeasurementSummary(token, patientId),
      ]);
      const errors: string[] = [];
      if (statusResult.status === "fulfilled") {
        setSyncStatus(statusResult.value);
      } else {
        const raw = statusResult.reason instanceof Error ? statusResult.reason.message : "Sync status failed";
        errors.push(raw);
      }
      if (metricsResult.status === "fulfilled") {
        setSummary(metricsResult.value);
      } else {
        const raw = metricsResult.reason instanceof Error ? metricsResult.reason.message : "Tiles failed";
        errors.push(raw);
      }
      if (errors.length) {
        const joined = errors.join(" · ");
        throw new Error(
          /Failed to fetch|network|fetch|busy|503/i.test(joined)
            ? "API unreachable (server busy or restarting). Wait a few seconds and refresh."
            : joined,
        );
      }
    },
    [user],
  );

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const result = await loadFamilyPatients(token, user);
      setPatients(result.patients);
      const nextActive = result.active?.id || result.patients[0]?.id || null;
      setActiveId(nextActive);
      setError(null);
      if (nextActive) {
        try {
          await loadPatientData(nextActive);
          setError(null);
        } catch (err) {
          const raw = err instanceof Error ? err.message : "Could not load member data";
          setError(
            raw === "Failed to fetch" || /network|fetch|unreachable/i.test(raw)
              ? "API unreachable (server busy or restarting). Wait a few seconds and refresh."
              : raw,
          );
        }
      } else {
        setSyncStatus(null);
        setSummary(null);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Could not load family profiles";
      setError(
        raw === "Failed to fetch" || /network|fetch/i.test(raw)
          ? "API unreachable (server busy or restarting). Wait a few seconds and refresh."
          : raw,
      );
    }
  }, [user, loadPatientData]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  const active = patients.find((p) => p.id === activeId) || patients[0];

  async function onSelectPatient(id: string) {
    if (!user) return;
    setStoredPatientId(id);
    setActiveId(id);
    setSyncDetail(null);
    try {
      await loadPatientData(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load sync status");
    }
  }

  async function onSyncActive() {
    if (!user || !activeId) return;
    setBusy(true);
    setError(null);
    setSyncDetail(null);
    try {
      const token = await user.getIdToken();
      const result = await syncGoogleHealth(token, activeId, 7);
      const counts = result.counts
        ? Object.entries(result.counts)
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ")
        : "";
      setSyncDetail(
        [
          result.message,
          counts ? `By metric — ${counts}` : null,
          result.window_start && result.window_end
            ? `Window ${result.window_start} → ${result.window_end}`
            : null,
        ]
          .filter(Boolean)
          .join(" · "),
      );
      await loadPatientData(activeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setBusy(false);
    }
  }

  async function onSyncAll() {
    if (!user) return;
    setBusy(true);
    setError(null);
    setSyncDetail(null);
    try {
      const token = await user.getIdToken();
      const result = await syncAllGoogleHealth(token, 2);
      const lines = (result.results || [])
        .map(
          (r) =>
            `${r.member_name || r.patient_id}: ${r.status}${r.written != null ? ` (${r.written})` : ""}`,
        )
        .join("; ");
      setSyncDetail([result.message, lines || null].filter(Boolean).join(" · "));
      if (activeId) await loadPatientData(activeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync all failed");
    } finally {
      setBusy(false);
    }
  }

  const tiles = summary?.tiles;
  const heartValue = tiles?.heart || tiles?.hrv || "—";
  const heartHint = tiles?.hrv
    ? `HRV ${tiles.hrv}${tiles.heart ? ` · RHR ${tiles.heart}` : ""}`
    : "Resting rate & HRV";
  const sleepValue = tiles?.sleep || "—";
  const vitalsValue = tiles?.steps || tiles?.spo2 || "—";
  const vitalsHint = [
    tiles?.steps ? `Steps ${tiles.steps}` : null,
    tiles?.spo2 ? `SpO₂ ${tiles.spo2}` : null,
    !tiles?.spo2 && !tiles?.steps ? "Latest readings" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <AppShell
      title="Today"
      subtitle="Observations and trends only — missing values stay unavailable, never invented."
    >
      <PatientSwitcher
        patients={patients}
        activeId={activeId}
        onChange={(id) => void onSelectPatient(id)}
      />

      {active ? (
        <p className="muted active-patient-line">
          Showing data for <strong>{active.display_name}</strong>
          {active.google_health_email ? ` · ${active.google_health_email}` : ""}
        </p>
      ) : null}

      <section className="panel" aria-labelledby="sync-heading">
        <h2 id="sync-heading">Google Health sync</h2>
        <p className="muted">
          Use Sync now to pull Fitbit / Google Health data into this app. Tiles below update from
          stored measurements after a successful sync.
        </p>
        {syncStatus ? (
          <p className="muted">
            {syncStatus.configured ? "credentials saved" : "no credentials"} ·{" "}
            {syncStatus.enabled ? "enabled" : "disabled"} ·{" "}
            {syncStatus.oauth_connected ? "Google connected" : "not connected"}
            {syncStatus.last_sync_at
              ? ` · last sync ${syncStatus.last_sync_status || "done"} at ${syncStatus.last_sync_at}`
              : " · never synced"}
            {typeof summary?.total === "number" ? ` · ${summary.total} stored readings` : ""}
            {syncStatus.last_sync_error ? ` · ${syncStatus.last_sync_error}` : ""}
          </p>
        ) : (
          <p className="muted">Select a member to see sync status.</p>
        )}
        <div className="form-actions">
          <button
            type="button"
            className="cta"
            disabled={busy || !activeId || !syncStatus?.enabled || !syncStatus?.oauth_connected}
            onClick={() => void onSyncActive()}
          >
            {busy ? "Syncing…" : active ? `Sync now — ${active.display_name}` : "Sync now"}
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={() => void onSyncAll()}>
            Sync all members
          </button>
          <Link className="ghost" href="/settings/">
            Credentials
          </Link>
        </div>
        {syncDetail ? <p role="status">{syncDetail}</p> : null}
      </section>

      {error ? (
        <div className="form-actions" role="alert">
          <p className="warn" style={{ margin: 0 }}>
            {error}
          </p>
          <button type="button" className="ghost" disabled={busy} onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}

      <section className="metric-grid" aria-label="Health overview">
        <MetricTile
          href="/cardiovascular/"
          label="Heart"
          value={heartValue}
          hint={heartHint}
          tone="heart"
        />
        <MetricTile
          href="/sleep/"
          label="Sleep"
          value={sleepValue}
          hint={tiles?.sleep ? "Latest sleep session" : "Last night summary"}
          tone="sleep"
        />
        <MetricTile
          href="/measurements/"
          label="Vitals"
          value={vitalsValue}
          hint={vitalsHint}
          tone="activity"
        />
        <MetricTile href="/reports/" label="Reports" value="PDF" hint="Generate on demand" tone="report" />
        <MetricTile
          href="/family/"
          label="Family"
          value={`${patients.length || 0}`}
          hint="Add more health profiles"
          tone="share"
        />
        <MetricTile
          href="/settings/"
          label="Connected"
          value={syncStatus?.oauth_connected ? "On" : "Off"}
          hint="Health sync & access"
          tone="activity"
        />
      </section>

      <AnalyzeWithChatGpt patientId={activeId} memberName={active?.display_name} />

      <section className="panel">
        <h2>Visual analytics</h2>
        <p className="muted">
          Open charts for heart, sleep, and vitals. Empty days stay blank — values are never invented.
        </p>
        <div className="form-actions">
          <Link className="cta" href="/analytics/">
            Open analytics
          </Link>
          <Link className="ghost" href="/cardiovascular/">
            Heart
          </Link>
          <Link className="ghost" href="/sleep/">
            Sleep
          </Link>
          <Link className="ghost" href="/measurements/">
            Vitals
          </Link>
        </div>
      </section>

      <section className="panel">
        <h2>Multi-member health data</h2>
        <p className="muted">
          After Connect Google + Sync now, Heart / Sleep / Vitals fill from stored measurements. Empty
          stays &quot;—&quot; when Google has no samples yet (never invented).
        </p>
        <Link className="cta" href="/family/">
          Add family member health profile
        </Link>
      </section>
    </AppShell>
  );
}
