"use client";

import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { useEffect, useState } from "react";
import { getFirebaseDb } from "../lib/firebase";

type AlertRow = { id: string; at: string; level: "attention" | "urgent"; title: string; detail: string; emailed?: number };

function when(iso: string, tz: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: tz }).format(ms);
}

export function RecentAlerts({ patientId, timezone }: { patientId: string | null; timezone: string }) {
  const [rows, setRows] = useState<AlertRow[] | null>(null);

  useEffect(() => {
    if (!patientId) return;
    let cancelled = false;
    getDocs(query(collection(getFirebaseDb(), "patients", patientId, "alerts"), orderBy("at", "desc"), limit(10)))
      .then((snap) => {
        if (cancelled) return;
        setRows(
          snap.docs.map((d) => {
            const x = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              at: String(x.at ?? ""),
              level: x.level === "urgent" ? "urgent" : "attention",
              title: String(x.title ?? "Alert"),
              detail: String(x.detail ?? ""),
              emailed: typeof x.emailed === "number" ? x.emailed : undefined,
            };
          }),
        );
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  return (
    <section className="panel" aria-labelledby="recent-alerts-heading">
      <h2 id="recent-alerts-heading">Recent alerts</h2>
      {!rows ? (
        <p className="muted">Loading...</p>
      ) : !rows.length ? (
        <p className="muted">No alerts so far. Everything has been within the normal range.</p>
      ) : (
        <ul className="member-list">
          {rows.map((a) => (
            <li key={a.id} className="member-row">
              <div>
                <strong className={a.level === "urgent" ? "alert-urgent" : "alert-attention"}>
                  {a.level === "urgent" ? "Urgent" : "Needs attention"}: {a.title}
                </strong>
                <p className="muted">
                  {when(a.at, timezone)}
                  {a.emailed ? ` - emailed to ${a.emailed}` : ""}
                </p>
                {a.detail ? <p>{a.detail}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
