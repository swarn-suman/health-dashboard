/**
 * Builds a PDF from synthetic data so layout changes can be reviewed without real patient data.
 *   npx tsx scripts/sample-report.mts [days] [out.pdf]
 */
import { writeFileSync } from "node:fs";
import { analyze } from "../src/lib/clinical/analysis";
import { buildReportPdf } from "../src/lib/clinical/pdf";
import { addDays, localToMs } from "../src/lib/clinical/time";
import type { ClinicalEvent, LoadedReportData, Measurement } from "../src/lib/clinical/types";

const days = Number(process.argv[2] ?? 30);
const out = process.argv[3] ?? "/tmp/sample-report.pdf";
const tz = "Asia/Kolkata";
const toDay = "2026-12-14";
const fromDay = addDays(toDay, -(days - 1));

let seed = 7;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};

const measurements: Measurement[] = [];
const events: ClinicalEvent[] = [];
for (let i = 0; i < days; i++) {
  const day = addDays(fromDay, i);
  const drift = i * 0.12;
  if (rnd() > 0.06) measurements.push({ metric: "resting_heart_rate", value: Math.round(68 + drift + rnd() * 4), timestamp: `${day}T00:00:00`, unit: "bpm" });
  if (rnd() > 0.1) measurements.push({ metric: "hrv_rmssd", value: Math.round(34 - i * 0.15 + rnd() * 8), timestamp: `${day}T00:00:00`, unit: "ms" });
  if (rnd() > 0.1) {
    measurements.push({ metric: "spo2", value: Math.round((96 + rnd() * 2) * 10) / 10, timestamp: `${day}T00:00:00`, unit: "%" });
    if (i % 9 === 4) measurements.push({ metric: "spo2", value: 90 + Math.floor(rnd() * 2), timestamp: `${day}T03:10:00.000Z`, unit: "%" });
  }
  if (rnd() > 0.08) measurements.push({ metric: "sleep", value: Math.round(330 + rnd() * 140), timestamp: `${addDays(day, -1)}T22:${String(10 + Math.floor(rnd() * 40))}:00+05:30`, unit: "minutes" });
  measurements.push({ metric: "steps", value: Math.round(2500 + rnd() * 5500), timestamp: `${day}T00:00:00`, unit: "steps" });
  for (let m = 0; m < 24 * 60; m += 15) {
    const hour = m / 60;
    const night = hour < 6;
    const base = night ? 58 : 76 + (hour > 17 && hour < 19 ? 14 : 0);
    const v = Math.round(base + drift / 2 + rnd() * 10 + (rnd() > 0.992 ? 38 : 0));
    const ms = localToMs(day, Math.floor(hour), m % 60, 0, tz);
    measurements.push({ metric: "heart_rate", value: v, timestamp: new Date(ms).toISOString(), unit: "bpm" });
  }
  for (const hour of [8, 20]) {
    events.push({
      type: "bp",
      at: new Date(localToMs(day, hour, 15, 0, tz)).toISOString(),
      systolic: Math.round(124 + drift * 0.6 + rnd() * 16 + (hour === 8 ? 6 : 0)),
      diastolic: Math.round(76 + rnd() * 10),
      pulse: Math.round(70 + rnd() * 10),
    });
  }
  if (i % 7 === 0) events.push({ type: "weight", at: new Date(localToMs(day, 7, 0, 0, tz)).toISOString(), weight_kg: Math.round((64 + i * 0.07) * 10) / 10 });
  if (i % 8 === 3) {
    events.push({
      type: "symptom",
      at: new Date(localToMs(day, 18, 40, 0, tz)).toISOString(),
      symptom: i % 16 === 3 ? "Palpitations" : "Shortness of breath",
      severity: i % 16 === 3 ? 4 : 2,
      duration_min: 10,
      text: "After climbing stairs",
    });
  }
}
events.push({ type: "note", at: new Date(localToMs(addDays(toDay, -3), 9, 0, 0, tz)).toISOString(), text: "Medication taken late on two mornings. Slept poorly after wedding." });

const data: LoadedReportData = {
  patientId: "demo",
  patientName: "Sample Patient",
  timezone: tz,
  profile: {
    date_of_birth: "1962-04-18",
    sex: "female",
    height_cm: 158,
    conditions: ["Coronary artery disease", "Hypertension", "Type 2 diabetes"],
    history_notes: "Stent placed 2023 (LAD). Echo 2025: EF 50%. No known arrhythmia.",
    allergies: ["Penicillin"],
    implanted_devices: ["Coronary stent (LAD, 2023)"],
    cardiologist_name: "Dr. A. Sharma",
    hospital: "City Heart Institute",
    emergency_contact: "Family - +91 90000 00000",
    medications: [
      { name: "Aspirin", dose: "75 mg", schedule: "Once daily, after lunch", purpose: "Antiplatelet" },
      { name: "Atorvastatin", dose: "40 mg", schedule: "Once daily, night", purpose: "Cholesterol" },
      { name: "Metoprolol", dose: "25 mg", schedule: "Twice daily", purpose: "Heart rate / BP" },
    ],
    targets: { bp_systolic_max: 130, bp_diastolic_max: 80 },
  },
  measurements,
  events,
  truncated: {},
  readCount: measurements.length + events.length,
};

const analysis = analyze(data, { fromDay, toDay });
const built = await buildReportPdf(data, analysis, { generatedAt: new Date(`${toDay}T12:30:00Z`) });
writeFileSync(out, Buffer.from(built.bytes));
console.log(`wrote ${out}: ${built.pages} pages, ${built.bytes.byteLength} bytes, id ${built.reportId}, flags=${analysis.flags.length}`);
