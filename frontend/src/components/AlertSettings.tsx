"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { getAlertSettings, saveAlertSettings, sendAlertTest, type AlertSettings } from "../services/api";

export function AlertSettingsPanel() {
  const { user, sessionReady } = useAuth();
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      setSettings(await getAlertSettings(await user.getIdToken()));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load alert settings");
    }
  }, [user]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  async function update(patch: Parameters<typeof saveAlertSettings>[1], done: string) {
    if (!user) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      setSettings(await saveAlertSettings(await user.getIdToken(), patch));
      setMessage(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  async function onTest() {
    if (!user) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const { result } = await sendAlertTest(await user.getIdToken());
      setMessage(result.sent ? "Test email sent to your own address." : "Nothing was sent. Check the Resend settings above.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the test email");
    } finally {
      setBusy(false);
    }
  }

  function toggleMute(email: string) {
    if (!settings) return;
    const muted = new Set(settings.muted_emails);
    if (muted.has(email)) muted.delete(email);
    else muted.add(email);
    void update({ muted_emails: [...muted] }, muted.has(email) ? `${email} will no longer get alerts.` : `${email} will get alerts.`);
  }

  const everyone = settings ? [...new Set([...settings.recipients, ...settings.muted_emails])].sort() : [];

  return (
    <section className="cardless-section panel" aria-labelledby="alerts-heading">
      <h2 id="alerts-heading">Health alerts by email</h2>
      <p className="muted">
        Every few minutes the server checks each member against general healthy-adult limits, the targets saved on the
        Clinical page, and their own recent history. When something is outside the normal range, everyone below gets one
        email with the reading and a link that opens the latest doctor report.
      </p>
      {!settings ? (
        <p className="muted">{error || "Loading..."}</p>
      ) : (
        <>
          {!settings.email_ready ? (
            <p className="warn">Email is not set up yet. Save and enable the Resend API above, or alerts are only listed in the app.</p>
          ) : null}
          <div className="settings-form">
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  disabled={busy}
                  onChange={(e) => void update({ enabled: e.target.checked }, e.target.checked ? "Alerts turned on." : "Alerts turned off.")}
                />{" "}
                Send alert emails
              </span>
            </label>
            <label>
              Which alerts to email
              <select
                value={settings.min_level}
                disabled={busy}
                onChange={(e) => void update({ min_level: e.target.value as AlertSettings["min_level"] }, "Saved.")}
              >
                <option value="attention">Everything outside normal (needs attention and urgent)</option>
                <option value="urgent">Urgent only</option>
              </select>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={settings.include_values}
                  disabled={busy}
                  onChange={(e) =>
                    void update({ include_values: e.target.checked }, e.target.checked ? "Emails will include the readings." : "Emails will hide the readings.")
                  }
                />{" "}
                Include the actual readings in the email (otherwise it only says to open the app)
              </span>
            </label>
          </div>
          <h3>Who gets alerts</h3>
          <ul className="member-list">
            {everyone.map((email) => {
              const muted = settings.muted_emails.includes(email);
              return (
                <li key={email} className="member-row">
                  <div>
                    <strong>{email}</strong>
                    <p className="muted">{muted ? "Muted" : "Receives alerts"}</p>
                  </div>
                  <button type="button" className="ghost" disabled={busy} onClick={() => toggleMute(email)}>
                    {muted ? "Turn on" : "Mute"}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="form-actions">
            <button type="button" className="ghost" disabled={busy || !settings.email_ready} onClick={() => void onTest()}>
              Send me a test alert
            </button>
          </div>
        </>
      )}
      {message ? <p role="status">{message}</p> : null}
      {error && settings ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}
    </section>
  );
}
