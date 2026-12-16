"use client";

import { useCallback, useEffect, useState } from "react";
import { AnalyticsBoard } from "../../components/AnalyticsBoard";
import { AppShell } from "../../components/AppShell";
import { useAuth } from "../../lib/auth-context";
import { getStoredPatientId, loadFamilyPatients } from "../../lib/patients";
import { listMeasurements } from "../../services/api";

export default function MeasurementsPage() {
  const { user, sessionReady } = useAuth();
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);
  const [patientLabel, setPatientLabel] = useState<string>("");

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const family = await loadFamilyPatients(token, user);
      const patientId = family.active?.id || getStoredPatientId() || family.patients[0]?.id;
      if (!patientId) {
        setRows([]);
        setPatientLabel("");
        return;
      }
      setPatientLabel(family.active?.display_name || patientId);
      const result = await listMeasurements(token, patientId, 40);
      setRows(result.measurements);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load measurements");
    }
  }, [user]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  return (
    <AppShell
      title="Vitals"
      subtitle="Steps, SpO₂, and recent readings. Charts use stored data only."
    >
      <AnalyticsBoard focus="vitals" />

      <section className="panel">
        <h2>Recent readings{patientLabel ? ` · ${patientLabel}` : ""}</h2>
        {error ? (
          <p role="alert" className="warn">
            {error}
          </p>
        ) : null}
        {rows.length === 0 && !error ? (
          <p className="muted">No stored readings yet. Connect Google Health and run Sync now on Home.</p>
        ) : (
          <ul className="member-list">
            {rows.map((row) => (
              <li key={String(row.id || `${row.metric}-${row.timestamp}`)} className="member-row">
                <div>
                  <strong>{String(row.metric).replaceAll("_", " ")}</strong>
                  <p className="muted member-meta">
                    {String(row.value)}
                    {row.unit ? ` ${row.unit}` : ""}
                    {row.timestamp ? ` · ${String(row.timestamp)}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
