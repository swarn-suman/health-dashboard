"use client";

import { useCallback, useEffect, useState } from "react";
import { PatientSwitcher } from "./PatientSwitcher";
import { MetricTrendChart } from "./MetricTrendChart";
import { useAuth } from "../lib/auth-context";
import { loadFamilyPatients, setStoredPatientId } from "../lib/patients";
import {
  getPatientAnalytics,
  type PatientAnalytics,
  type PatientProfile,
} from "../services/api";

const DAY_OPTIONS = [7, 14, 30] as const;

export function AnalyticsBoard({
  focus,
}: {
  focus?: "heart" | "sleep" | "vitals" | "all";
}) {
  const { user, sessionReady } = useAuth();
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [days, setDays] = useState<(typeof DAY_OPTIONS)[number]>(14);
  const [data, setData] = useState<PatientAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadAnalytics = useCallback(
    async (patientId: string, windowDays: number) => {
      if (!user) return;
      setLoading(true);
      try {
        const token = await user.getIdToken();
        const result = await getPatientAnalytics(token, patientId, windowDays);
        setData(result);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load analytics");
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [user],
  );

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const family = await loadFamilyPatients(token, user);
      setPatients(family.patients);
      const next = family.active?.id || family.patients[0]?.id || null;
      setActiveId(next);
      if (next) await loadAnalytics(next, days);
      else {
        setData(null);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load family profiles");
    }
  }, [user, days, loadAnalytics]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  const active = patients.find((p) => p.id === activeId) || patients[0];
  const series = data?.series;
  const showHeart = !focus || focus === "heart" || focus === "all";
  const showSleep = !focus || focus === "sleep" || focus === "all";
  const showVitals = !focus || focus === "vitals" || focus === "all";

  async function onSelectPatient(id: string) {
    setStoredPatientId(id);
    setActiveId(id);
    await loadAnalytics(id, days);
  }

  async function onDays(next: (typeof DAY_OPTIONS)[number]) {
    setDays(next);
    if (activeId) await loadAnalytics(activeId, next);
  }

  return (
    <>
      <PatientSwitcher patients={patients} activeId={activeId} onChange={(id) => void onSelectPatient(id)} />

      <section className="panel analytics-toolbar" aria-label="Analytics window">
        <div>
          <h2>Trends{active ? ` · ${active.display_name}` : ""}</h2>
          <p className="muted">
            Daily views from stored observations only. Empty charts mean no data in this window.
          </p>
        </div>
        <div className="day-toggle" role="group" aria-label="Window">
          {DAY_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              className={days === option ? "ghost active-toggle" : "ghost"}
              disabled={loading}
              onClick={() => void onDays(option)}
            >
              {option}d
            </button>
          ))}
        </div>
      </section>

      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}

      {loading && !data ? <p className="muted">Loading trends…</p> : null}

      <div className="chart-grid">
        {showHeart ? (
          <>
            <MetricTrendChart
              title="Resting heart rate"
              metric="resting_heart_rate"
              points={series?.resting_heart_rate || []}
              color="var(--heart)"
              soft="var(--heart-soft)"
            />
            <MetricTrendChart
              title="Heart rate (daily avg)"
              metric="heart_rate"
              points={series?.heart_rate || []}
              color="#c5221f"
              soft="var(--heart-soft)"
            />
            <MetricTrendChart
              title="HRV (RMSSD)"
              metric="hrv_rmssd"
              points={series?.hrv_rmssd || []}
              color="#a50e0e"
              soft="var(--heart-soft)"
            />
          </>
        ) : null}

        {showSleep ? (
          <MetricTrendChart
            title="Sleep duration"
            metric="sleep"
            points={series?.sleep || []}
            color="var(--sleep)"
            soft="var(--sleep-soft)"
            mode="bar"
          />
        ) : null}

        {showVitals ? (
          <>
            <MetricTrendChart
              title="Steps"
              metric="steps"
              points={series?.steps || []}
              color="var(--activity)"
              soft="var(--activity-soft)"
              mode="bar"
            />
            <MetricTrendChart
              title="SpO₂"
              metric="spo2"
              points={series?.spo2 || []}
              color="#137333"
              soft="var(--activity-soft)"
            />
          </>
        ) : null}
      </div>

      {data?.stats && Object.keys(data.stats).length ? (
        <section className="panel">
          <h2>Window summary</h2>
          <ul className="stat-grid">
            {Object.entries(data.stats).map(([metric, st]) => (
              <li key={metric}>
                <strong>{metric.replaceAll("_", " ")}</strong>
                <p className="muted">
                  latest {String(st.latest)} · avg {String(st.avg)} · {st.count} day
                  {st.count === 1 ? "" : "s"}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
