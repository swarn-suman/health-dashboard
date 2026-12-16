"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AppShell } from "../../components/AppShell";
import { useAuth } from "../../lib/auth-context";
import {
  addFamilyPatient,
  loadFamilyPatients,
  removeFamilyPatient,
  setStoredPatientId,
} from "../../lib/patients";
import type { PatientProfile } from "../../services/api";

export default function FamilyPage() {
  const { user, sessionReady } = useAuth();
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [name, setName] = useState("");
  const [relationship, setRelationship] = useState("family");
  const [googleEmail, setGoogleEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await loadFamilyPatients(token, user);
      setPatients(result.patients);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load family");
    }
  }, [user]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  async function onAdd(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await addFamilyPatient(token, {
        display_name: name.trim(),
        relationship,
        google_health_email: googleEmail.trim() || undefined,
        timezone: "Asia/Kolkata",
      });
      if (result.needs_token_refresh) {
        await user.getIdToken(true);
      }
      setName("");
      setGoogleEmail("");
      setRelationship("family");
      setMessage(result.message);
      await load();
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Could not add family member";
      setError(
        raw === "Failed to fetch" || /network|fetch/i.test(raw)
          ? "API unreachable (server busy or restarting). Wait a few seconds and try again."
          : raw,
      );
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(patient: PatientProfile) {
    if (!user) return;
    if (patient.id === "primary") {
      setError("Cannot delete the primary family profile. Rename it instead, or delete other members.");
      return;
    }
    if (patients.length <= 1) {
      setError("Cannot delete the last family health profile.");
      return;
    }
    const ok = window.confirm(
      `Delete ${patient.display_name}? This removes their health profile, credentials, and stored measurements.`,
    );
    if (!ok) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await removeFamilyPatient(token, patient.id);
      if (result.needs_token_refresh) {
        await user.getIdToken(true);
      }
      setMessage(result.message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete family member");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell
      title="Family"
      subtitle="Each person gets their own health profile. Sync Google Health per member when ready."
    >
      <section className="panel" aria-labelledby="profiles-heading">
        <h2 id="profiles-heading">Health profiles</h2>
        {patients.length === 0 ? (
          <p className="muted">No profiles yet. Add the first family member below.</p>
        ) : (
          <ul className="member-list">
            {patients.map((p) => (
              <li key={p.id} className="member-row">
                <div>
                  <strong>{p.display_name}</strong>
                  <p className="muted member-meta">
                    {p.relationship}
                    {p.google_health_configured
                      ? p.google_health_enabled
                        ? " · credentials saved · sync on"
                        : " · credentials saved · sync off"
                      : " · no credentials yet"}
                    {p.google_health_email ? ` · ${p.google_health_email}` : ""}
                  </p>
                </div>
                <div className="member-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={() => {
                      setStoredPatientId(p.id);
                      window.location.href = "/dashboard/";
                    }}
                  >
                    View
                  </button>
                  <button
                    type="button"
                    className="ghost danger"
                    disabled={busy || patients.length <= 1 || p.id === "primary"}
                    title={
                      p.id === "primary"
                        ? "Primary profile cannot be deleted"
                        : patients.length <= 1
                          ? "Cannot delete the last profile"
                          : "Delete this health profile"
                    }
                    onClick={() => void onDelete(p)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="cardless-section panel" aria-labelledby="add-profile-heading">
        <h2 id="add-profile-heading">Add family member</h2>
        <p className="muted">
          Creates a separate data space for their vitals, sleep, and reports. Optionally note which
          Google account will supply their Google Health / Fitbit data.
        </p>
        <form onSubmit={onAdd} className="settings-form">
          <label>
            Name
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Saurabh"
              required
            />
          </label>
          <label>
            Relationship
            <select value={relationship} onChange={(e) => setRelationship(e.target.value)}>
              <option value="self">Self</option>
              <option value="spouse">Spouse / partner</option>
              <option value="parent">Parent</option>
              <option value="child">Child</option>
              <option value="family">Family</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>
            Google Health account email (optional)
            <input
              type="email"
              value={googleEmail}
              onChange={(e) => setGoogleEmail(e.target.value)}
              placeholder="their-google@gmail.com"
              autoComplete="off"
            />
          </label>
          <div className="form-actions">
            <button type="submit" className="cta" disabled={busy || !name.trim()}>
              {busy ? "Adding…" : "Add health profile"}
            </button>
          </div>
        </form>
      </section>

      {message ? <p role="status">{message}</p> : null}
      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}
    </AppShell>
  );
}
