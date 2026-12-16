"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { analyze } from "../lib/clinical/analysis";
import { estimateReads, loadReportData } from "../lib/clinical/load";
import { addDays, daysBetween, todayIn } from "../lib/clinical/time";
import type { PatientProfile } from "../services/api";

const PRESETS = [
  { id: "7", label: "7 days", days: 7 },
  { id: "14", label: "14 days", days: 14 },
  { id: "30", label: "30 days", days: 30 },
  { id: "90", label: "90 days", days: 90 },
  { id: "custom", label: "Custom", days: 0 },
] as const;

type Result = {
  filename: string;
  pages: number;
  reportId: string;
  reads: number;
  flags: number;
  notes: string[];
};

function savePdf(bytes: ArrayBuffer, filename: string): void {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function DoctorReportPanel({
  patient,
  autoGenerate = false,
}: {
  patient: PatientProfile | undefined;
  autoGenerate?: boolean;
}) {
  const tz = patient?.timezone || "Asia/Kolkata";
  const today = todayIn(tz);
  const [preset, setPreset] = useState<(typeof PRESETS)[number]["id"]>(autoGenerate ? "7" : "30");
  const [fromDay, setFromDay] = useState(addDays(today, -29));
  const [toDay, setToDay] = useState(today);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const lastPdf = useRef<{ bytes: ArrayBuffer; filename: string } | null>(null);
  const autoStarted = useRef(false);

  const period = useMemo(() => {
    const chosen = PRESETS.find((p) => p.id === preset)!;
    if (chosen.id === "custom") return { fromDay, toDay };
    return { fromDay: addDays(today, -(chosen.days - 1)), toDay: today };
  }, [preset, fromDay, toDay, today]);

  const spanDays = daysBetween(period.fromDay, period.toDay).length;
  const invalid = !patient || period.fromDay > period.toDay || spanDays > 180;

  async function generate() {
    if (!patient || invalid) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setStage("Reading data from Firestore...");
      const data = await loadReportData(
        { id: patient.id, display_name: patient.display_name, timezone: tz },
        period,
      );
      setStage("Analysing...");
      const analysis = analyze(data, period);
      setStage("Drawing charts and building the PDF...");
      const { buildReportPdf } = await import("../lib/clinical/pdf");
      const built = await buildReportPdf(data, analysis);
      lastPdf.current = { bytes: built.bytes, filename: built.filename };
      savePdf(built.bytes, built.filename);
      const notes: string[] = [];
      const truncated = Object.keys(data.truncated);
      if (truncated.length) {
        notes.push(`Very large period: only the most recent records were used for ${truncated.join(", ")}.`);
      }
      if (!data.events.some((e) => e.type === "bp")) {
        notes.push("No blood pressure entries in this period. Add readings on the Clinical page for a fuller report.");
      }
      if (!data.profile.conditions.length && !data.profile.medications.length) {
        notes.push("Heart history and medicines are empty. Fill them in on the Clinical page.");
      }
      setResult({
        filename: built.filename,
        pages: built.pages,
        reportId: built.reportId,
        reads: data.readCount,
        flags: analysis.flags.length,
        notes,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not build the report");
    } finally {
      setBusy(false);
      setStage("");
    }
  }

  useEffect(() => {
    if (!autoGenerate || autoStarted.current || !patient || invalid) return;
    autoStarted.current = true;
    void generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoGenerate, patient, invalid]);

  return (
    <section className="panel" aria-labelledby="doctor-report-heading">
      <h2 id="doctor-report-heading">Doctor report (cardiac)</h2>
      {autoGenerate ? (
        <p role="status">Opened from a health alert email. Building the latest 7-day report for you now.</p>
      ) : null}
      <p className="muted">
        Built on this device from the data already synced to Firebase: heart rate, resting rate, HRV, oxygen, sleep,
        steps, plus blood pressure, symptoms and medicines from the{" "}
        <Link href="/clinical/">Clinical log</Link>. Charts are drawn into the PDF, and every page carries the
        health.saketsuman.com watermark with the period and report ID.
      </p>
      <div className="preset-row" role="group" aria-label="Report period">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={p.id === preset ? "chip active" : "chip"}
            aria-pressed={p.id === preset}
            onClick={() => setPreset(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>
      {preset === "custom" ? (
        <div className="clinical-row settings-form">
          <label>
            From
            <input type="date" value={fromDay} max={toDay} onChange={(e) => setFromDay(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={toDay} min={fromDay} max={today} onChange={(e) => setToDay(e.target.value)} />
          </label>
        </div>
      ) : null}
      <p className="muted">
        {period.fromDay} to {period.toDay} ({spanDays} days, about {estimateReads(spanDays).toLocaleString()} Firestore
        reads of the 50,000 free per day).
        {spanDays > 180 ? " Choose 180 days or fewer." : ""}
      </p>
      <div className="form-actions">
        <button type="button" className="cta" disabled={busy || invalid} onClick={() => void generate()}>
          {busy ? stage || "Working..." : "Generate doctor report PDF"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}
      {result ? (
        <div role="status">
          <p>
            <strong>{result.filename}</strong> downloaded: {result.pages} pages, {result.flags} item(s) flagged for the
            doctor, report ID {result.reportId} ({result.reads.toLocaleString()} reads).
          </p>
          <button
            type="button"
            className="ghost"
            onClick={() => lastPdf.current && savePdf(lastPdf.current.bytes, lastPdf.current.filename)}
          >
            Download again
          </button>
          {result.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </div>
      ) : null}
    </section>
  );
}
