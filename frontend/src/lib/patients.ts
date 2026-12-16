"use client";

import type { User } from "firebase/auth";
import { listPatientsDirect } from "./direct-reads";
import { createPatient, deletePatient, listPatients, type PatientProfile } from "../services/api";

const STORAGE_KEY = "fhm.activePatientId";

export function getStoredPatientId(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(STORAGE_KEY);
}

export function setStoredPatientId(patientId: string): void {
  window.localStorage.setItem(STORAGE_KEY, patientId);
}

export async function loadFamilyPatients(
  idToken: string,
  user?: User | null,
): Promise<{
  patients: PatientProfile[];
  active: PatientProfile | null;
}> {
  let patients: PatientProfile[] | null = null;
  let hint: string | null | undefined;
  if (user) {
    try {
      patients = await listPatientsDirect(user);
    } catch {
      patients = null;
    }
  }
  if (!patients) {
    const result = await listPatients(idToken);
    patients = result.patients;
    hint = result.selected_hint;
  }
  const stored = getStoredPatientId();
  const active =
    patients.find((p) => p.id === stored) ||
    patients.find((p) => p.id === hint) ||
    patients[0] ||
    null;
  if (active) setStoredPatientId(active.id);
  return { patients, active };
}

export async function addFamilyPatient(
  idToken: string,
  body: {
    display_name: string;
    relationship?: string;
    timezone?: string;
    google_health_email?: string;
  },
) {
  const result = await createPatient(idToken, body);
  setStoredPatientId(result.patient.id);
  return result;
}

export async function removeFamilyPatient(idToken: string, patientId: string) {
  const result = await deletePatient(idToken, patientId);
  const stored = getStoredPatientId();
  if (stored === patientId) {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return result;
}
