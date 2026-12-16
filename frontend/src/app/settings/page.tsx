"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertSettingsPanel } from "../../components/AlertSettings";
import { AppShell } from "../../components/AppShell";
import { useAuth } from "../../lib/auth-context";
import { getStoredPatientId, setStoredPatientId } from "../../lib/patients";
import {
  addMember,
  clearGoogleHealthSettings,
  clearResendSettings,
  getGoogleHealthSettings,
  getMembers,
  getResendSettings,
  listPatients,
  removeMember,
  saveGoogleHealthSettings,
  saveResendSettings,
  startGoogleHealthConnect,
  syncGoogleHealth,
  type FamilyMember,
  type GoogleHealthSettingsStatus,
  type PatientProfile,
  type ResendSettingsStatus,
} from "../../services/api";

export default function SettingsPage() {
  const { user, sessionReady, signOutAndRedirect } = useAuth();
  const [status, setStatus] = useState<GoogleHealthSettingsStatus | null>(null);
  const [resendStatus, setResendStatus] = useState<ResendSettingsStatus | null>(null);
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState<string>("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"caregiver" | "viewer">("caregiver");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState(
    "https://api.saketsuman.com/api/v1/integrations/google-health/callback",
  );
  const [enabled, setEnabled] = useState(false);
  const [resendApiKey, setResendApiKey] = useState("");
  const [resendFromEmail, setResendFromEmail] = useState("");
  const [resendEnabled, setResendEnabled] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const gh = params.get("gh");
    if (!gh) return;
    const msg = params.get("message");
    const patientId = params.get("patient_id");
    if (gh === "connected") {
      setMessage("Google Health connected. Enable sync if needed, then run Sync now.");
      if (patientId) setSelectedPatientId(patientId);
    } else if (gh === "error") {
      setError(msg || "Google Health connect failed");
      if (patientId) setSelectedPatientId(patientId);
    }
    window.history.replaceState({}, "", "/settings/");
  }, []);

  const loadCredentialForm = useCallback(async (token: string, patientId: string) => {
    if (!patientId) {
      setStatus(null);
      setClientId("");
      setClientSecret("");
      setEnabled(false);
      return;
    }
    const next = await getGoogleHealthSettings(token, patientId);
    setStatus(next);
    setClientId(next.client_id || "");
    setRedirectUri(
      next.redirect_uri ||
        "https://api.saketsuman.com/api/v1/integrations/google-health/callback",
    );
    setEnabled(next.enabled);
    setClientSecret("");
  }, []);

  const load = useCallback(async () => {
    if (!user) return;
    setError(null);
    try {
      const token = await user.getIdToken();
      const [family, patientList, resend] = await Promise.all([
        getMembers(token),
        listPatients(token),
        getResendSettings(token),
      ]);
      setMembers(family.members);
      setPatients(patientList.patients);
      setResendStatus(resend);
      setResendFromEmail(resend.from_email || "");
      setResendEnabled(resend.enabled);
      setResendApiKey("");

      const preferred =
        getStoredPatientId() ||
        patientList.selected_hint ||
        patientList.patients[0]?.id ||
        "";
      const active =
        patientList.patients.find((p) => p.id === preferred)?.id ||
        patientList.patients[0]?.id ||
        "";
      setSelectedPatientId(active);
      if (active) {
        setStoredPatientId(active);
        await loadCredentialForm(token, active);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings");
    }
  }, [user, loadCredentialForm]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  async function onSelectPatient(patientId: string) {
    setSelectedPatientId(patientId);
    setStoredPatientId(patientId);
    setMessage(null);
    setError(null);
    if (!user || !patientId) return;
    setBusy(true);
    try {
      const token = await user.getIdToken();
      await loadCredentialForm(token, patientId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load member credentials");
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!user || !selectedPatientId) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const next = await saveGoogleHealthSettings(token, {
        patient_id: selectedPatientId,
        client_id: clientId.trim(),
        client_secret: clientSecret.trim() || undefined,
        redirect_uri: redirectUri.trim(),
        enabled,
      });
      setStatus(next);
      setClientSecret("");
      const who = next.member_name || "member";
      setMessage(
        next.enabled
          ? `Credentials saved for ${who} and sync enabled.`
          : `Credentials saved for ${who}. Enable sync when Fitbit Air is linked.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onAddMember(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await addMember(token, newEmail.trim(), newRole);
      setMembers(result.members);
      setNewEmail("");
      setMessage(
        result.member.status === "active"
          ? `${result.member.email} added as ${result.member.role}.`
          : `${result.member.email} invited as ${result.member.role}. They can sign in with Google.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add member");
    } finally {
      setBusy(false);
    }
  }

  async function onRemoveMember(email: string) {
    if (!user) return;
    if (!window.confirm(`Remove access for ${email}?`)) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await removeMember(token, email);
      setMembers(result.members);
      setMessage(`Removed ${email}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove member");
    } finally {
      setBusy(false);
    }
  }

  async function onClear() {
    if (!user || !selectedPatientId) return;
    const who = status?.member_name || "this member";
    if (!window.confirm(`Remove Google Health credentials for ${who}?`)) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const token = await user.getIdToken();
      const next = await clearGoogleHealthSettings(token, selectedPatientId);
      setStatus(next);
      setClientId("");
      setClientSecret("");
      setEnabled(false);
      setMessage(`Cleared credentials for ${next.member_name || who}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Clear failed");
    } finally {
      setBusy(false);
    }
  }

  async function onConnectGoogle() {
    if (!user || !selectedPatientId) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await startGoogleHealthConnect(token, selectedPatientId);
      window.location.href = result.authorization_url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start Google Health connect");
      setBusy(false);
    }
  }

  async function onSyncNow() {
    if (!user || !selectedPatientId) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const result = await syncGoogleHealth(token, selectedPatientId, 7);
      const token2 = await user.getIdToken();
      await loadCredentialForm(token2, selectedPatientId);
      setMessage(result.message || `Sync ${result.status}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setBusy(false);
    }
  }

  async function onSaveResend(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const next = await saveResendSettings(token, {
        api_key: resendApiKey.trim() || undefined,
        from_email: resendFromEmail.trim(),
        enabled: resendEnabled,
      });
      setResendStatus(next);
      setResendApiKey("");
      setResendFromEmail(next.from_email || "");
      setResendEnabled(next.enabled);
      setMessage(
        next.enabled
          ? "Resend API saved and email notifications enabled."
          : "Resend API saved. Enable when you are ready to send email.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save Resend settings");
    } finally {
      setBusy(false);
    }
  }

  async function onClearResend() {
    if (!user) return;
    if (!window.confirm("Remove stored Resend API credentials?")) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const token = await user.getIdToken();
      const next = await clearResendSettings(token);
      setResendStatus(next);
      setResendApiKey("");
      setResendFromEmail("");
      setResendEnabled(false);
      setMessage("Resend credentials cleared.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear Resend settings");
    } finally {
      setBusy(false);
    }
  }

  const selectedName =
    patients.find((p) => p.id === selectedPatientId)?.display_name || status?.member_name;

  return (
    <AppShell title="Settings" subtitle="Login access, Resend email, and per-member Google Health.">
      <>
          <section className="panel" aria-labelledby="account-heading">
            <h2 id="account-heading">Account</h2>
            <p className="muted">Signed in as {user?.email}</p>
            <button type="button" className="ghost" onClick={() => void signOutAndRedirect()}>
              Sign out
            </button>
          </section>

          <section className="cardless-section panel" aria-labelledby="members-heading">
            <h2 id="members-heading">Login access</h2>
            <p className="muted">
              People who can sign in. Health profiles are managed under{" "}
              <Link href="/family/">Family</Link>.
            </p>

            <ul className="member-list">
              {members.map((member) => (
                <li key={member.email} className="member-row">
                  <div>
                    <strong>{member.email}</strong>
                    <p className="muted member-meta">
                      {member.role}
                      {member.status ? ` · ${member.status}` : ""}
                      {member.locked ? " · server allowlist" : ""}
                    </p>
                  </div>
                  {!member.locked && member.role !== "owner" ? (
                    <button
                      type="button"
                      className="ghost"
                      disabled={busy}
                      onClick={() => void onRemoveMember(member.email)}
                    >
                      Remove
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>

            <form onSubmit={onAddMember} className="settings-form add-member-form">
              <h3 className="form-subheading">Add login member</h3>
              <label>
                Google email
                <input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="family.member@gmail.com"
                  required
                  autoComplete="off"
                />
              </label>
              <label>
                Role
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as "caregiver" | "viewer")}
                >
                  <option value="caregiver">Caregiver (view + manage)</option>
                  <option value="viewer">Viewer (read only)</option>
                </select>
              </label>
              <div className="form-actions">
                <button type="submit" className="cta" disabled={busy || !newEmail.trim()}>
                  {busy ? "Adding…" : "Add member"}
                </button>
              </div>
            </form>
          </section>

          <section className="cardless-section panel" aria-labelledby="resend-heading">
            <h2 id="resend-heading">Resend email</h2>
            <p className="muted">
              Used for daily summaries and sharing notices. Create an API key at{" "}
              <a href="https://resend.com" target="_blank" rel="noreferrer">
                resend.com
              </a>
              . From address must be a verified domain/sender.
            </p>
            {resendStatus ? (
              <p className="muted">
                Status: {resendStatus.configured ? "configured" : "not configured"} · source{" "}
                {resendStatus.source} · {resendStatus.enabled ? "enabled" : "disabled"}
                {resendStatus.api_key_configured ? " · API key saved" : ""}
              </p>
            ) : null}
            <form onSubmit={onSaveResend} className="settings-form">
              <label>
                API key
                <input
                  type="password"
                  value={resendApiKey}
                  onChange={(e) => setResendApiKey(e.target.value)}
                  autoComplete="new-password"
                  placeholder={
                    resendStatus?.api_key_configured
                      ? "Leave blank to keep existing key"
                      : "re_xxxxxxxx"
                  }
                />
              </label>
              <label>
                From email
                <input
                  type="text"
                  value={resendFromEmail}
                  onChange={(e) => setResendFromEmail(e.target.value)}
                  required
                  placeholder="Family Health <alerts@saketsuman.com>"
                  autoComplete="off"
                />
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={resendEnabled}
                  onChange={(e) => setResendEnabled(e.target.checked)}
                />
                Enable Resend email notifications
              </label>
              <div className="form-actions">
                <button type="submit" className="cta" disabled={busy || !resendFromEmail.trim()}>
                  {busy ? "Saving…" : "Save Resend"}
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => void onClearResend()}
                >
                  Clear Resend
                </button>
              </div>
            </form>
          </section>

          <AlertSettingsPanel />

          <section className="cardless-section panel" aria-labelledby="google-health-heading">
            <h2 id="google-health-heading">Google Health credentials by member</h2>
            <p className="muted">
              Save the OAuth client ID/secret, enable sync, then Connect the member&apos;s Google
              Health account and run Sync now. Credentials alone do not pull Fitbit data.
            </p>

            {patients.length === 0 ? (
              <p className="muted">
                No health profiles yet.{" "}
                <Link href="/family/">Add a family member</Link> first.
              </p>
            ) : (
              <form onSubmit={onSubmit} className="settings-form">
                <label>
                  Family member
                  <select
                    value={selectedPatientId}
                    onChange={(e) => void onSelectPatient(e.target.value)}
                    required
                  >
                    {patients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.display_name}
                        {p.relationship ? ` (${p.relationship})` : ""}
                      </option>
                    ))}
                  </select>
                </label>

                {status ? (
                  <p className="muted">
                    {selectedName ? <strong>{selectedName}</strong> : "Member"} ·{" "}
                    {status.configured ? "credentials present" : "not configured"} ·{" "}
                    {status.enabled ? "sync enabled" : "sync disabled"} ·{" "}
                    {status.oauth_connected ? "Google connected" : "Google not connected"}
                    {status.last_sync_at ? ` · last sync ${status.last_sync_status || "done"}` : ""}
                    {status.last_sync_error ? ` · ${status.last_sync_error}` : ""}
                  </p>
                ) : null}

                <label>
                  Client ID
                  <input
                    type="text"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    autoComplete="off"
                    required
                    placeholder="xxxx.apps.googleusercontent.com"
                  />
                </label>
                <label>
                  Client secret
                  <input
                    type="password"
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                    autoComplete="new-password"
                    placeholder={
                      status?.client_secret_configured
                        ? "Leave blank to keep existing secret"
                        : "Paste client secret"
                    }
                  />
                </label>
                <label>
                  Redirect URI
                  <input
                    type="url"
                    value={redirectUri}
                    onChange={(e) => setRedirectUri(e.target.value)}
                    autoComplete="off"
                    required
                  />
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                  />
                  Enable Google Health sync for {selectedName || "this member"}
                </label>
                <div className="form-actions">
                  <button type="submit" className="cta" disabled={busy || !selectedPatientId}>
                    {busy ? "Saving…" : selectedName ? `Save for ${selectedName}` : "Save credentials"}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || !selectedPatientId || !status?.configured}
                    onClick={() => void onConnectGoogle()}
                  >
                    Connect Google
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={
                      busy || !selectedPatientId || !status?.enabled || !status?.oauth_connected
                    }
                    onClick={() => void onSyncNow()}
                  >
                    Sync now
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || !selectedPatientId}
                    onClick={() => void onClear()}
                  >
                    Clear for member
                  </button>
                </div>
              </form>
            )}
          </section>
      </>

      {message ? <p role="status">{message}</p> : null}
      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}
    </AppShell>
  );
}
