"use client";

import { useCallback, useEffect, useState } from "react";
import { AnalyzeWithChatGpt } from "../../components/AnalyzeWithChatGpt";
import { AppShell } from "../../components/AppShell";
import { DoctorReportPanel } from "../../components/DoctorReportPanel";
import { PatientSwitcher } from "../../components/PatientSwitcher";
import { useAuth } from "../../lib/auth-context";
import { loadFamilyPatients, setStoredPatientId } from "../../lib/patients";
import {
  downloadReportPdf,
  generateReport,
  listReports,
  type HealthReport,
  type PatientProfile,
} from "../../services/api";

type ReportKind = "daily" | "weekly" | "monthly";

export default function ReportsPage() {
  const { user, sessionReady } = useAuth();
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [reports, setReports] = useState<HealthReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState<ReportKind | null>(null);
  const [fromAlert, setFromAlert] = useState(false);

  const loadReports = useCallback(
    async (patientId: string) => {
      if (!user || !patientId) return;
      const token = await user.getIdToken();
      const result = await listReports(token, patientId);
      setReports(result.reports);
    },
    [user],
  );

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const linked = params.get("patient");
      if (linked && /^[A-Za-z0-9_-]{1,64}$/.test(linked)) setStoredPatientId(linked);
      setFromAlert(params.get("alert") === "1");
      const token = await user.getIdToken();
      const result = await loadFamilyPatients(token, user);
      setPatients(result.patients);
      const nextActive = result.active?.id || result.patients[0]?.id || null;
      setActiveId(nextActive);
      setError(null);
      if (nextActive) {
        await loadReports(nextActive);
      } else {
        setReports([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load reports");
    }
  }, [user, loadReports]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  const active = patients.find((p) => p.id === activeId) || patients[0];

  async function onSelectPatient(id: string) {
    if (!user) return;
    setStoredPatientId(id);
    setActiveId(id);
    setStatus(null);
    try {
      await loadReports(id);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load reports");
    }
  }

  async function onGenerate(kind: ReportKind) {
    if (!user || !activeId) return;
    setBusy(true);
    setGenerating(kind);
    setStatus(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await generateReport(token, activeId, kind);
      setStatus(result.message || `${kind} report ready.`);
      await loadReports(activeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Report generation failed");
    } finally {
      setBusy(false);
      setGenerating(null);
    }
  }

  async function onDownload(report: HealthReport) {
    if (!user || !activeId) return;
    setError(null);
    try {
      const token = await user.getIdToken();
      await downloadReportPdf(token, activeId, report.id, report.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
    }
  }

  return (
    <AppShell title="Reports" subtitle="Doctor-ready cardiac report with charts, plus quick weekly and monthly summaries.">
      <PatientSwitcher patients={patients} activeId={activeId} onChange={(id) => void onSelectPatient(id)} />

      <DoctorReportPanel key={fromAlert ? "alert" : "normal"} patient={active} autoGenerate={fromAlert} />

      <AnalyzeWithChatGpt patientId={activeId} memberName={active?.display_name} />

      <section className="panel" aria-labelledby="generate-heading">
        <h2 id="generate-heading">Quick summaries</h2>
        <p className="muted">
          Builds a PDF from stored observations for {active ? active.display_name : "the selected member"}.
          Missing metrics stay blank — never invented. Cron still runs on schedule when configured.
        </p>
        <div className="form-actions">
          <button
            type="button"
            className="cta"
            disabled={busy || !activeId}
            onClick={() => void onGenerate("weekly")}
          >
            {generating === "weekly" ? "Building…" : "Weekly PDF"}
          </button>
          <button
            type="button"
            className="ghost"
            disabled={busy || !activeId}
            onClick={() => void onGenerate("monthly")}
          >
            {generating === "monthly" ? "Building…" : "Monthly PDF"}
          </button>
          <button
            type="button"
            className="ghost"
            disabled={busy || !activeId}
            onClick={() => void onGenerate("daily")}
          >
            {generating === "daily" ? "Building…" : "Daily PDF"}
          </button>
        </div>
        {status ? <p role="status">{status}</p> : null}
      </section>

      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}

      <section className="panel" aria-labelledby="list-heading">
        <h2 id="list-heading">Generated reports</h2>
        {!reports.length ? (
          <p className="muted">No reports yet. Generate one above after syncing health data.</p>
        ) : (
          <ul className="report-list">
            {reports.map((report) => (
              <li key={report.id} className="report-row">
                <div>
                  <strong>{report.title || `${report.report_type} report`}</strong>
                  <p className="muted">
                    {report.period_label || report.period_key || "—"}
                    {typeof report.observation_count === "number"
                      ? ` · ${report.observation_count} observations`
                      : ""}
                    {report.created_at ? ` · ${report.created_at}` : ""}
                    {report.source ? ` · ${report.source}` : ""}
                  </p>
                </div>
                <button type="button" className="ghost" onClick={() => void onDownload(report)}>
                  Download PDF
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
