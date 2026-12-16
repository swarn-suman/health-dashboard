"use client";

import type { User } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { getFirebaseDb } from "./firebase";
import type {
  GoogleHealthSettingsStatus,
  MeasurementSummary,
  PatientProfile,
} from "../services/api";

/**
 * Read-only views served straight from Firestore under security rules. They keep
 * Home usable when the e2-micro API is slow or down. Callers fall back to the API
 * when these return null or throw.
 */

type TileLatest = MeasurementSummary["latest"];

const STALE_RUNNING_MS = 10 * 60 * 1000;

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

export function formatTiles(latest: TileLatest): MeasurementSummary["tiles"] {
  const fmt = (metric: string, suffix = ""): string | null => {
    const item = latest[metric];
    if (!item || item.value === null || item.value === undefined) return null;
    const unit = item.unit || suffix;
    const num = Number(item.value);
    if (Number.isNaN(num)) return `${String(item.value)}${unit ? ` ${unit}` : ""}`.trim();
    if (metric === "sleep") {
      const hours = Math.floor(num / 60);
      const mins = Math.floor(num % 60);
      return `${hours}h ${String(mins).padStart(2, "0")}m`;
    }
    const text = Number.isInteger(num) ? num.toFixed(0) : num.toFixed(1);
    return `${text}${unit ? ` ${unit}` : ""}`.trim();
  };
  return {
    heart: fmt("resting_heart_rate", "bpm") ?? fmt("heart_rate", "bpm"),
    hrv: fmt("hrv_rmssd", "ms"),
    sleep: fmt("sleep", "min"),
    spo2: fmt("spo2", "%"),
    steps: fmt("steps", "steps"),
  };
}

function toProfile(id: string, data: Record<string, unknown>): PatientProfile {
  return {
    id,
    display_name: str(data.display_name) || id,
    relationship: str(data.relationship) || "family",
    timezone: str(data.timezone) || "Asia/Kolkata",
    google_health_email: str(data.google_health_email),
    notes: str(data.notes),
    family_id: str(data.family_id) || undefined,
    google_health_configured: Boolean(data.google_health_configured),
    google_health_enabled: Boolean(data.google_health_enabled),
  };
}

export async function listPatientsDirect(user: User): Promise<PatientProfile[] | null> {
  const tokenResult = await user.getIdTokenResult();
  const claim = tokenResult.claims.patients;
  if (!claim || typeof claim !== "object") return null;
  const ids = Object.keys(claim as Record<string, unknown>).sort();
  if (!ids.length) return null;
  const db = getFirebaseDb();
  const snaps = await Promise.all(ids.map((id) => getDoc(doc(db, "patients", id))));
  const patients = snaps
    .filter((snap) => snap.exists())
    .map((snap) => toProfile(snap.id, snap.data() as Record<string, unknown>));
  patients.sort((a, b) => a.display_name.toLowerCase().localeCompare(b.display_name.toLowerCase()));
  return patients.length ? patients : null;
}

export async function loadPatientHomeDirect(
  patientId: string,
): Promise<{ summary: MeasurementSummary | null; status: GoogleHealthSettingsStatus } | null> {
  const snap = await getDoc(doc(getFirebaseDb(), "patients", patientId));
  if (!snap.exists()) return null;
  const data = snap.data() as Record<string, unknown>;

  const tile = data.tile_snapshot as { latest?: TileLatest; total_hint?: number } | undefined;
  const latest = tile?.latest && typeof tile.latest === "object" ? tile.latest : null;
  const summary: MeasurementSummary | null =
    latest && Object.keys(latest).length
      ? {
          patient_id: patientId,
          total: Number(tile?.total_hint) || Object.keys(latest).length,
          counts: Object.fromEntries(Object.keys(latest).map((metric) => [metric, 1])),
          latest,
          tiles: formatTiles(latest),
        }
      : null;

  const sync = (data.sync_status || {}) as Record<string, unknown>;
  let lastStatus = str(sync.last_sync_status);
  let lastError = str(sync.last_sync_error);
  const lastAt = str(sync.last_sync_at);
  if (lastStatus === "running" && lastAt && Date.now() - Date.parse(lastAt) > STALE_RUNNING_MS) {
    lastStatus = "error";
    lastError = lastError || "Previous sync timed out — try Sync now again";
  }
  const connected = Boolean(data.google_health_oauth_connected);
  const status: GoogleHealthSettingsStatus = {
    configured: Boolean(data.google_health_configured),
    enabled: Boolean(data.google_health_enabled),
    client_id: "",
    client_secret_configured: Boolean(data.google_health_configured),
    redirect_uri: "",
    source: "none",
    patient_id: patientId,
    member_name: str(data.display_name),
    oauth_connected: connected,
    last_sync_at: lastAt,
    last_sync_status: lastStatus,
    last_sync_error: lastError,
    last_sync_counts: (sync.last_sync_counts as Record<string, number> | undefined) ?? null,
  };
  return { summary, status };
}
