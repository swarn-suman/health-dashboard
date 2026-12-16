"use client";

import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import { getFirebaseAuth } from "./firebase";
import { formatApiDetail, getApiBaseUrl } from "../services/api";

export function watchAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(getFirebaseAuth(), callback);
}

export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(getFirebaseAuth());
}

export async function getIdToken(forceRefresh = false): Promise<string | null> {
  const user = getFirebaseAuth().currentUser;
  if (!user) return null;
  return user.getIdToken(forceRefresh);
}

export type BootstrapStatus = {
  bootstrapped: boolean;
  owner_uid?: string;
  patient_id?: string;
  caller_is_owner?: boolean;
};

export async function fetchBootstrapStatus(idToken: string): Promise<BootstrapStatus> {
  const res = await fetch(`${getApiBaseUrl()}/api/v1/bootstrap/status`, {
    headers: { Authorization: `Bearer ${idToken}`, Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = `Bootstrap status ${res.status}`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      detail = formatApiDetail(body.detail, detail);
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<BootstrapStatus>;
}

export async function bootstrapOwner(idToken: string): Promise<{ message: string }> {
  const res = await fetch(`${getApiBaseUrl()}/api/v1/bootstrap/owner`, {
    method: "POST",
    headers: { Authorization: `Bearer ${idToken}`, Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = `Bootstrap failed (${res.status})`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      detail = formatApiDetail(body.detail, detail);
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<{ message: string }>;
}

export type SessionResult = {
  authorized: boolean;
  bootstrapped: boolean;
  owner_uid?: string;
  caller_is_owner?: boolean;
  message: string;
  needs_token_refresh?: boolean;
};

export async function ensureSession(idToken: string): Promise<SessionResult> {
  const res = await fetch(`${getApiBaseUrl()}/api/v1/bootstrap/session`, {
    method: "POST",
    headers: { Authorization: `Bearer ${idToken}`, Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = `Sign-in rejected (${res.status})`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      detail = formatApiDetail(body.detail, detail);
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<SessionResult>;
}
