"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "../../components/AppShell";
import { PatientSwitcher } from "../../components/PatientSwitcher";
import { RecentAlerts } from "../../components/RecentAlerts";
import { useAuth } from "../../lib/auth-context";
import {
  addClinicalEvent,
  deleteClinicalEvent,
  loadClinicalEvents,
  loadClinicalProfile,
  saveClinicalProfile,
} from "../../lib/clinical/load";
import { fmtDateTime, localHm, localToMs, todayIn } from "../../lib/clinical/time";
import {
  EMPTY_PROFILE,
  SYMPTOMS,
  type ClinicalEvent,
  type ClinicalEventType,
  type ClinicalProfile,
  type ClinicalTargets,
  type Medication,
} from "../../lib/clinical/types";
import { loadFamilyPatients, setStoredPatientId } from "../../lib/patients";
import type { PatientProfile } from "../../services/api";

const TARGET_FIELDS: Array<{ key: keyof ClinicalTargets; label: string; hint: string }> = [
  { key: "resting_hr_max", label: "Resting heart rate - upper limit (bpm)", hint: "e.g. 100" },
  { key: "bp_systolic_max", label: "Blood pressure - top number limit", hint: "e.g. 130" },
  { key: "bp_diastolic_max", label: "Blood pressure - bottom number limit", hint: "e.g. 80" },
  { key: "spo2_min", label: "Oxygen saturation - lower limit (%)", hint: "e.g. 94" },
  { key: "daily_steps", label: "Daily steps goal", hint: "e.g. 5000" },
  { key: "sleep_hours_min", label: "Sleep goal (hours)", hint: "e.g. 7" },
];

const listToText = (items: string[]) => items.join("\n");
const textToList = (text: string) =>
  text
    .split(/[\n,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

function num(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

function nowInput(tz: string): string {
  const now = Date.now();
  return `${todayIn(tz, now)}T${localHm(now, tz)}`;
}

function inputToIso(value: string, tz: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  return new Date(localToMs(m[1]!, Number(m[2]), Number(m[3]), 0, tz)).toISOString();
}

function describe(ev: ClinicalEvent): string {
  switch (ev.type) {
    case "bp":
      return `Blood pressure ${ev.systolic}/${ev.diastolic}${ev.pulse ? `, pulse ${ev.pulse}` : ""}`;
    case "symptom":
      return `${ev.symptom}${ev.severity ? ` (severity ${ev.severity}/5)` : ""}${
        ev.duration_min ? `, ${ev.duration_min} min` : ""
      }${ev.text ? ` - ${ev.text}` : ""}`;
    case "weight":
      return `Weight ${ev.weight_kg} kg`;
    default:
      return ev.text || "Note";
  }
}

export default function ClinicalPage() {
  const { user, sessionReady } = useAuth();
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [profile, setProfile] = useState<ClinicalProfile>(EMPTY_PROFILE);
  const [conditions, setConditions] = useState("");
  const [allergies, setAllergies] = useState("");
  const [devices, setDevices] = useState("");
  const [events, setEvents] = useState<ClinicalEvent[]>([]);
  const [canWrite, setCanWrite] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [kind, setKind] = useState<ClinicalEventType>("bp");
  const [when, setWhen] = useState("");
  const [systolic, setSystolic] = useState("");
  const [diastolic, setDiastolic] = useState("");
  const [pulse, setPulse] = useState("");
  const [symptom, setSymptom] = useState<string>(SYMPTOMS[0]);
  const [severity, setSeverity] = useState("3");
  const [duration, setDuration] = useState("");
  const [weight, setWeight] = useState("");
  const [text, setText] = useState("");

  const active = useMemo(() => patients.find((p) => p.id === activeId) ?? patients[0], [patients, activeId]);
  const tz = active?.timezone || "Asia/Kolkata";

  const loadPatientData = useCallback(
    async (patientId: string) => {
      if (!user) return;
      const [prof, recent, claims] = await Promise.all([
        loadClinicalProfile(patientId),
        loadClinicalEvents(patientId, undefined, 40),
        user.getIdTokenResult(),
      ]);
      setProfile(prof);
      setConditions(listToText(prof.conditions));
      setAllergies(listToText(prof.allergies));
      setDevices(listToText(prof.implanted_devices));
      setEvents(recent);
      const role = (claims.claims.patients as Record<string, string> | undefined)?.[patientId];
      setCanWrite(role === "owner" || role === "caregiver" || !role);
    },
    [user],
  );

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const result = await loadFamilyPatients(token, user);
      setPatients(result.patients);
      const next = result.active?.id || result.patients[0]?.id || null;
      setActiveId(next);
      if (next) await loadPatientData(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load clinical details");
    }
  }, [user, loadPatientData]);

  useEffect(() => {
    if (sessionReady && user) void load();
  }, [sessionReady, user, load]);

  useEffect(() => {
    setWhen(nowInput(tz));
  }, [tz]);

  async function onSelect(id: string) {
    setStoredPatientId(id);
    setActiveId(id);
    setMessage(null);
    try {
      await loadPatientData(id);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load clinical details");
    }
  }

  function updateMed(index: number, patch: Partial<Medication>) {
    setProfile((p) => ({
      ...p,
      medications: p.medications.map((m, i) => (i === index ? { ...m, ...patch } : m)),
    }));
  }

  function updateTarget(key: keyof ClinicalTargets, value: string) {
    setProfile((p) => {
      const targets = { ...p.targets };
      const n = num(value);
      if (n === undefined) delete targets[key];
      else targets[key] = n;
      return { ...p, targets };
    });
  }

  async function onSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!activeId) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      await saveClinicalProfile(activeId, {
        ...profile,
        conditions: textToList(conditions),
        allergies: textToList(allergies),
        implanted_devices: textToList(devices),
        medications: profile.medications.filter((m) => m.name.trim()),
      });
      setMessage("Clinical profile saved. It will appear in the next doctor report.");
      await loadPatientData(activeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the profile");
    } finally {
      setBusy(false);
    }
  }

  async function onAddEvent(e: FormEvent) {
    e.preventDefault();
    if (!activeId || !user) return;
    const at = inputToIso(when, tz);
    if (!at) {
      setError("Choose a valid date and time");
      return;
    }
    const event: ClinicalEvent = { type: kind, at };
    if (kind === "bp") {
      event.systolic = num(systolic);
      event.diastolic = num(diastolic);
      event.pulse = num(pulse);
      if (!event.systolic || !event.diastolic) {
        setError("Enter both blood pressure numbers");
        return;
      }
    } else if (kind === "symptom") {
      event.symptom = symptom;
      event.severity = num(severity);
      event.duration_min = num(duration);
      event.text = text.trim() || undefined;
    } else if (kind === "weight") {
      event.weight_kg = num(weight);
      if (!event.weight_kg) {
        setError("Enter the weight in kg");
        return;
      }
    } else {
      event.text = text.trim();
      if (!event.text) {
        setError("Write a short note");
        return;
      }
    }
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      await addClinicalEvent(activeId, event, user.uid);
      setMessage("Saved.");
      setSystolic("");
      setDiastolic("");
      setPulse("");
      setDuration("");
      setWeight("");
      setText("");
      setWhen(nowInput(tz));
      setEvents(await loadClinicalEvents(activeId, undefined, 40));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Check the values and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(ev: ClinicalEvent) {
    if (!activeId || !ev.id) return;
    if (!window.confirm("Delete this entry?")) return;
    try {
      await deleteClinicalEvent(activeId, ev.id);
      setEvents((list) => list.filter((x) => x.id !== ev.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete");
    }
  }

  return (
    <AppShell
      title="Clinical log"
      subtitle="Heart history, medicines, home blood pressure and symptoms. Everything here goes into the doctor report."
    >
      <PatientSwitcher patients={patients} activeId={activeId} onChange={(id) => void onSelect(id)} />

      {error ? (
        <p role="alert" className="warn">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      {!canWrite ? <p className="muted">You have view-only access. Ask an owner or caregiver to edit.</p> : null}

      <RecentAlerts patientId={active?.id ?? null} timezone={tz} />

      <section className="panel" aria-labelledby="log-heading">
        <h2 id="log-heading">Log a reading or symptom</h2>
        <p className="muted">
          A wearable cannot measure blood pressure or how she feels. Entries here give the doctor the missing half
          of the picture, with the heart rate at that moment attached automatically.
        </p>
        <form className="settings-form" onSubmit={onAddEvent}>
          <label>
            What are you recording?
            <select value={kind} onChange={(e) => setKind(e.target.value as ClinicalEventType)} disabled={!canWrite}>
              <option value="bp">Blood pressure</option>
              <option value="symptom">Symptom (chest pain, palpitations, ...)</option>
              <option value="weight">Weight</option>
              <option value="note">Note (medicine missed, doctor visit, ...)</option>
            </select>
          </label>
          <label>
            When
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} disabled={!canWrite} />
          </label>
          {kind === "bp" ? (
            <div className="clinical-row">
              <label>
                Top (systolic)
                <input inputMode="numeric" value={systolic} onChange={(e) => setSystolic(e.target.value)} placeholder="120" />
              </label>
              <label>
                Bottom (diastolic)
                <input inputMode="numeric" value={diastolic} onChange={(e) => setDiastolic(e.target.value)} placeholder="80" />
              </label>
              <label>
                Pulse (optional)
                <input inputMode="numeric" value={pulse} onChange={(e) => setPulse(e.target.value)} placeholder="72" />
              </label>
            </div>
          ) : null}
          {kind === "symptom" ? (
            <>
              <label>
                Symptom
                <select value={symptom} onChange={(e) => setSymptom(e.target.value)}>
                  {SYMPTOMS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <div className="clinical-row">
                <label>
                  Severity (1 mild - 5 severe)
                  <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Lasted (minutes)
                  <input inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="10" />
                </label>
              </div>
              <label>
                What was she doing? (optional)
                <input type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Climbing stairs" />
              </label>
            </>
          ) : null}
          {kind === "weight" ? (
            <label>
              Weight (kg)
              <input inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} placeholder="64.5" />
            </label>
          ) : null}
          {kind === "note" ? (
            <label>
              Note
              <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
          ) : null}
          <div className="form-actions">
            <button type="submit" className="cta" disabled={busy || !canWrite || !activeId}>
              Save entry
            </button>
          </div>
        </form>

        <h3>Recent entries</h3>
        {!events.length ? (
          <p className="muted">Nothing logged yet.</p>
        ) : (
          <ul className="member-list">
            {events.map((ev) => (
              <li key={ev.id} className="member-row">
                <div>
                  <strong>{describe(ev)}</strong>
                  <p className="muted">{fmtDateTime(Date.parse(ev.at), tz)}</p>
                </div>
                {canWrite ? (
                  <button type="button" className="ghost danger" onClick={() => void onDelete(ev)}>
                    Delete
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="profile-heading">
        <h2 id="profile-heading">Heart history and medicines</h2>
        <p className="muted">Printed on page 1 of the doctor report. Leave anything unknown blank - nothing is guessed.</p>
        <form className="settings-form" onSubmit={onSaveProfile}>
          <div className="clinical-row">
            <label>
              Date of birth
              <input
                type="date"
                value={profile.date_of_birth ?? ""}
                onChange={(e) => setProfile({ ...profile, date_of_birth: e.target.value })}
              />
            </label>
            <label>
              Sex
              <select
                value={profile.sex ?? ""}
                onChange={(e) => setProfile({ ...profile, sex: e.target.value as ClinicalProfile["sex"] })}
              >
                <option value="">Not stated</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label>
              Height (cm)
              <input
                inputMode="numeric"
                value={profile.height_cm ?? ""}
                onChange={(e) => setProfile({ ...profile, height_cm: num(e.target.value) })}
              />
            </label>
          </div>
          <label>
            Heart conditions and diagnoses (one per line)
            <textarea rows={3} value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="Coronary artery disease&#10;Hypertension" />
          </label>
          <label>
            Stents, pacemaker, valves, surgeries (one per line)
            <textarea rows={2} value={devices} onChange={(e) => setDevices(e.target.value)} placeholder="Stent in LAD, 2023" />
          </label>
          <label>
            Allergies (one per line)
            <textarea rows={2} value={allergies} onChange={(e) => setAllergies(e.target.value)} />
          </label>
          <label>
            History, test results, ejection fraction, other notes
            <textarea
              rows={4}
              value={profile.history_notes ?? ""}
              onChange={(e) => setProfile({ ...profile, history_notes: e.target.value })}
            />
          </label>
          <div className="clinical-row">
            <label>
              Cardiologist
              <input type="text" value={profile.cardiologist_name ?? ""} onChange={(e) => setProfile({ ...profile, cardiologist_name: e.target.value })} />
            </label>
            <label>
              Hospital or clinic
              <input type="text" value={profile.hospital ?? ""} onChange={(e) => setProfile({ ...profile, hospital: e.target.value })} />
            </label>
          </div>
          <label>
            Emergency contact (name and phone)
            <input type="text" value={profile.emergency_contact ?? ""} onChange={(e) => setProfile({ ...profile, emergency_contact: e.target.value })} />
          </label>

          <h3>Medicines</h3>
          {profile.medications.map((m, i) => (
            <div key={i} className="med-row">
              <input type="text" aria-label="Medicine" placeholder="Medicine" value={m.name} onChange={(e) => updateMed(i, { name: e.target.value })} />
              <input type="text" aria-label="Dose" placeholder="Dose (75 mg)" value={m.dose} onChange={(e) => updateMed(i, { dose: e.target.value })} />
              <input type="text" aria-label="When" placeholder="When (morning, after food)" value={m.schedule} onChange={(e) => updateMed(i, { schedule: e.target.value })} />
              <input type="text" aria-label="Purpose" placeholder="What for" value={m.purpose ?? ""} onChange={(e) => updateMed(i, { purpose: e.target.value })} />
              <button
                type="button"
                className="ghost danger"
                onClick={() => setProfile((p) => ({ ...p, medications: p.medications.filter((_, j) => j !== i) }))}
              >
                Remove
              </button>
            </div>
          ))}
          <div className="form-actions">
            <button
              type="button"
              className="ghost"
              onClick={() =>
                setProfile((p) => ({ ...p, medications: [...p.medications, { name: "", dose: "", schedule: "", purpose: "" }] }))
              }
            >
              Add medicine
            </button>
          </div>

          <h3>Targets the doctor set</h3>
          <p className="muted">Leave blank to use general adult limits. These draw the dashed lines on the report charts.</p>
          <div className="clinical-grid">
            {TARGET_FIELDS.map((f) => (
              <label key={f.key}>
                {f.label}
                <input
                  inputMode="decimal"
                  placeholder={f.hint}
                  value={profile.targets[f.key] ?? ""}
                  onChange={(e) => updateTarget(f.key, e.target.value)}
                />
              </label>
            ))}
          </div>

          <div className="form-actions">
            <button type="submit" className="cta" disabled={busy || !canWrite || !activeId}>
              Save profile
            </button>
          </div>
        </form>
      </section>
    </AppShell>
  );
}
