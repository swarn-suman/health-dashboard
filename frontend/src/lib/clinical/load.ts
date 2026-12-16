"use client";

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  where,
} from "firebase/firestore";
import { getFirebaseDb } from "../firebase";
import { addDays } from "./time";
import {
  EMPTY_PROFILE,
  REPORT_METRICS,
  type ClinicalEvent,
  type ClinicalProfile,
  type LoadedReportData,
  type Measurement,
  type Metric,
  type ReportPeriod,
} from "./types";

/** Per-metric caps keep one report inside the Spark free read quota (50k/day). */
const METRIC_CAP: Record<Metric, number> = {
  heart_rate: 3000,
  resting_heart_rate: 400,
  hrv_rmssd: 400,
  spo2: 400,
  sleep: 400,
  steps: 400,
};
const EVENT_CAP = 1000;

export function estimateReads(periodDays: number): number {
  const perDay: Record<Metric, number> = {
    heart_rate: 100,
    resting_heart_rate: 1,
    hrv_rmssd: 2,
    spo2: 3,
    sleep: 1,
    steps: 1,
  };
  let total = 4 + periodDays * 4;
  for (const metric of REPORT_METRICS) {
    total += Math.min(METRIC_CAP[metric], Math.ceil(periodDays * perDay[metric]));
  }
  return total;
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
}

function numOrUndef(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanProfile(raw: Record<string, unknown> | undefined): ClinicalProfile {
  if (!raw) return { ...EMPTY_PROFILE };
  const targets = (raw.targets && typeof raw.targets === "object" ? raw.targets : {}) as Record<string, unknown>;
  const meds = Array.isArray(raw.medications) ? raw.medications : [];
  return {
    date_of_birth: typeof raw.date_of_birth === "string" ? raw.date_of_birth : undefined,
    sex: raw.sex === "female" || raw.sex === "male" || raw.sex === "other" ? raw.sex : "",
    height_cm: numOrUndef(raw.height_cm),
    conditions: strList(raw.conditions),
    history_notes: typeof raw.history_notes === "string" ? raw.history_notes : undefined,
    allergies: strList(raw.allergies),
    implanted_devices: strList(raw.implanted_devices),
    cardiologist_name: typeof raw.cardiologist_name === "string" ? raw.cardiologist_name : undefined,
    hospital: typeof raw.hospital === "string" ? raw.hospital : undefined,
    emergency_contact: typeof raw.emergency_contact === "string" ? raw.emergency_contact : undefined,
    medications: meds
      .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === "object")
      .map((m) => ({
        name: String(m.name ?? ""),
        dose: String(m.dose ?? ""),
        schedule: String(m.schedule ?? ""),
        purpose: typeof m.purpose === "string" ? m.purpose : undefined,
      }))
      .filter((m) => m.name),
    targets: {
      resting_hr_max: numOrUndef(targets.resting_hr_max),
      spo2_min: numOrUndef(targets.spo2_min),
      bp_systolic_max: numOrUndef(targets.bp_systolic_max),
      bp_diastolic_max: numOrUndef(targets.bp_diastolic_max),
      daily_steps: numOrUndef(targets.daily_steps),
      sleep_hours_min: numOrUndef(targets.sleep_hours_min),
    },
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : undefined,
  };
}

function cleanEvent(id: string, raw: Record<string, unknown>): ClinicalEvent | null {
  const type = raw.type;
  if (type !== "bp" && type !== "symptom" && type !== "weight" && type !== "note") return null;
  if (typeof raw.at !== "string") return null;
  return {
    id,
    type,
    at: raw.at,
    systolic: numOrUndef(raw.systolic),
    diastolic: numOrUndef(raw.diastolic),
    pulse: numOrUndef(raw.pulse),
    symptom: typeof raw.symptom === "string" ? raw.symptom : undefined,
    severity: numOrUndef(raw.severity),
    duration_min: numOrUndef(raw.duration_min),
    weight_kg: numOrUndef(raw.weight_kg),
    text: typeof raw.text === "string" ? raw.text : undefined,
    created_by: typeof raw.created_by === "string" ? raw.created_by : undefined,
  };
}

export async function loadClinicalProfile(patientId: string): Promise<ClinicalProfile> {
  const snap = await getDoc(doc(getFirebaseDb(), "patients", patientId, "clinical", "profile"));
  return cleanProfile(snap.exists() ? (snap.data() as Record<string, unknown>) : undefined);
}

export async function saveClinicalProfile(patientId: string, profile: ClinicalProfile): Promise<void> {
  const payload: Record<string, unknown> = {
    conditions: profile.conditions,
    allergies: profile.allergies,
    implanted_devices: profile.implanted_devices,
    medications: profile.medications.map((m) => ({
      name: m.name,
      dose: m.dose,
      schedule: m.schedule,
      purpose: m.purpose ?? "",
    })),
    targets: Object.fromEntries(Object.entries(profile.targets).filter(([, v]) => typeof v === "number")),
    updated_at: new Date().toISOString(),
  };
  const optional: Array<[string, unknown]> = [
    ["date_of_birth", profile.date_of_birth],
    ["sex", profile.sex],
    ["height_cm", profile.height_cm],
    ["history_notes", profile.history_notes],
    ["cardiologist_name", profile.cardiologist_name],
    ["hospital", profile.hospital],
    ["emergency_contact", profile.emergency_contact],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined && value !== "") payload[key] = value;
  }
  await setDoc(doc(getFirebaseDb(), "patients", patientId, "clinical", "profile"), payload);
}

export async function loadClinicalEvents(
  patientId: string,
  period?: ReportPeriod,
  max = EVENT_CAP,
): Promise<ClinicalEvent[]> {
  const col = collection(getFirebaseDb(), "patients", patientId, "clinical_events");
  const constraints = period
    ? [
        where("at", ">=", `${addDays(period.fromDay, -1)}T00:00:00`),
        where("at", "<=", `${addDays(period.toDay, 1)}T23:59:59.999Z`),
        orderBy("at", "asc"),
        limit(max),
      ]
    : [orderBy("at", "desc"), limit(max)];
  const snap = await getDocs(query(col, ...constraints));
  const events: ClinicalEvent[] = [];
  snap.forEach((d) => {
    const ev = cleanEvent(d.id, d.data() as Record<string, unknown>);
    if (ev) events.push(ev);
  });
  return events;
}

export async function addClinicalEvent(patientId: string, event: ClinicalEvent, uid: string): Promise<string> {
  const ref = doc(collection(getFirebaseDb(), "patients", patientId, "clinical_events"));
  const payload: Record<string, unknown> = { type: event.type, at: event.at, created_by: uid };
  const optional: Array<[string, unknown]> = [
    ["systolic", event.systolic],
    ["diastolic", event.diastolic],
    ["pulse", event.pulse],
    ["symptom", event.symptom],
    ["severity", event.severity],
    ["duration_min", event.duration_min],
    ["weight_kg", event.weight_kg],
    ["text", event.text],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined && value !== "" && !(typeof value === "number" && Number.isNaN(value))) {
      payload[key] = value;
    }
  }
  await setDoc(ref, payload);
  return ref.id;
}

export async function deleteClinicalEvent(patientId: string, eventId: string): Promise<void> {
  await deleteDoc(doc(getFirebaseDb(), "patients", patientId, "clinical_events", eventId));
}

async function loadMetric(
  patientId: string,
  metric: Metric,
  period: ReportPeriod,
): Promise<{ rows: Measurement[]; truncated: boolean; reads: number }> {
  const cap = METRIC_CAP[metric];
  const lower = addDays(period.fromDay, -2);
  const upper = `${addDays(period.toDay, 2)}T23:59:59.999Z`;
  const snap = await getDocs(
    query(
      collection(getFirebaseDb(), "patients", patientId, "measurements"),
      where("metric", "==", metric),
      where("timestamp", ">=", lower),
      where("timestamp", "<=", upper),
      orderBy("timestamp", "desc"),
      limit(cap),
    ),
  );
  const rows: Measurement[] = [];
  snap.forEach((d) => {
    const data = d.data() as Record<string, unknown>;
    const value = Number(data.value);
    if (typeof data.timestamp !== "string" || !Number.isFinite(value)) return;
    rows.push({
      metric,
      value,
      unit: typeof data.unit === "string" ? data.unit : null,
      timestamp: data.timestamp,
      device: typeof data.device === "string" ? data.device : null,
    });
  });
  return { rows, truncated: snap.size >= cap, reads: snap.size };
}

export async function loadReportData(
  patient: { id: string; display_name: string; timezone: string },
  period: ReportPeriod,
): Promise<LoadedReportData> {
  const [profile, events, metrics] = await Promise.all([
    loadClinicalProfile(patient.id),
    loadClinicalEvents(patient.id, period),
    Promise.all(REPORT_METRICS.map((m) => loadMetric(patient.id, m, period))),
  ]);
  const measurements: Measurement[] = [];
  const truncated: Partial<Record<Metric, boolean>> = {};
  let reads = 1 + events.length;
  REPORT_METRICS.forEach((metric, i) => {
    const result = metrics[i]!;
    measurements.push(...result.rows);
    if (result.truncated) truncated[metric] = true;
    reads += result.reads;
  });
  return {
    patientId: patient.id,
    patientName: patient.display_name,
    timezone: patient.timezone || "Asia/Kolkata",
    profile,
    measurements,
    events,
    truncated,
    readCount: reads,
  };
}
