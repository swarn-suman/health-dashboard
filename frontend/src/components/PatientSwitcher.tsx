"use client";

import Link from "next/link";
import type { PatientProfile } from "../services/api";

export function PatientSwitcher({
  patients,
  activeId,
  onChange,
}: {
  patients: PatientProfile[];
  activeId: string | null;
  onChange: (patientId: string) => void;
}) {
  if (!patients.length) {
    return (
      <div className="patient-switcher empty">
        <p className="muted">No family health profiles yet.</p>
        <Link className="cta" href="/family/">
          Add family member
        </Link>
      </div>
    );
  }

  return (
    <div className="patient-switcher" role="group" aria-label="Family member">
      <label className="switcher-label" htmlFor="patient-select">
        Viewing
      </label>
      <select
        id="patient-select"
        value={activeId || patients[0].id}
        onChange={(e) => onChange(e.target.value)}
      >
        {patients.map((p) => (
          <option key={p.id} value={p.id}>
            {p.display_name}
            {p.relationship ? ` · ${p.relationship}` : ""}
          </option>
        ))}
      </select>
      <Link className="switcher-add" href="/family/">
        Manage
      </Link>
    </div>
  );
}
