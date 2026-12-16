const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "https://api.YOURDOMAIN.com";

/** FastAPI may return detail as a string or a validation-error array/object. */
export function formatApiDetail(detail: unknown, fallback: string): string {
  if (detail == null || detail === "") return fallback;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const row = item as { msg?: string; loc?: unknown[]; type?: string };
          const where = Array.isArray(row.loc) ? row.loc.filter((x) => x !== "body").join(".") : "";
          if (row.msg && where) return `${where}: ${row.msg}`;
          if (row.msg) return row.msg;
        }
        return null;
      })
      .filter((x): x is string => Boolean(x));
    return parts.length ? parts.join("; ") : fallback;
  }
  if (typeof detail === "object") {
    const row = detail as { message?: string; msg?: string; detail?: string };
    if (typeof row.message === "string") return row.message;
    if (typeof row.msg === "string") return row.msg;
    if (typeof row.detail === "string") return row.detail;
    try {
      return JSON.stringify(detail);
    } catch {
      return fallback;
    }
  }
  return String(detail);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestSignal(existing?: AbortSignal | null): AbortSignal | undefined {
  if (existing) return existing;
  try {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(20000);
    }
  } catch {
    /* older browsers */
  }
  return undefined;
}

async function apiRequest<T>(
  path: string,
  idToken: string,
  init?: RequestInit,
): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const retryableMethod = method === "GET" || method === "HEAD";
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < (retryableMethod ? 4 : 1); attempt++) {
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${idToken}`,
          Accept: "application/json",
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...(init?.headers || {}),
        },
        cache: "no-store",
        // Prevent Home from hanging forever when the VM event loop is wedged.
        signal: requestSignal(init?.signal),
      });
      if (res.status === 503 && retryableMethod && attempt < 3) {
        await sleep(700 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        let detail = `API ${res.status}`;
        try {
          const body = (await res.json()) as { detail?: unknown };
          detail = formatApiDetail(body.detail, detail);
        } catch {
          /* ignore */
        }
        throw new Error(detail);
      }
      return res.json() as Promise<T>;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastError = err instanceof Error ? err : new Error(message);
      const networkFailure =
        message === "Failed to fetch" || /network|fetch|timeout|abort/i.test(message);
      if (!retryableMethod || !networkFailure || attempt >= 3) {
        throw lastError;
      }
      await sleep(700 * (attempt + 1));
    }
  }
  throw lastError || new Error("API request failed");
}

export async function apiGet<T>(path: string, idToken: string): Promise<T> {
  return apiRequest<T>(path, idToken);
}

export async function apiPost<T>(path: string, idToken: string, body: unknown): Promise<T> {
  return apiRequest<T>(path, idToken, { method: "POST", body: JSON.stringify(body) });
}

export async function apiPut<T>(path: string, idToken: string, body: unknown): Promise<T> {
  return apiRequest<T>(path, idToken, { method: "PUT", body: JSON.stringify(body) });
}

export async function apiDelete<T>(path: string, idToken: string, body?: unknown): Promise<T> {
  return apiRequest<T>(
    path,
    idToken,
    body === undefined
      ? { method: "DELETE" }
      : { method: "DELETE", body: JSON.stringify(body) },
  );
}

export function getApiBaseUrl(): string {
  return API_BASE;
}

export type GoogleHealthSettingsStatus = {
  configured: boolean;
  enabled: boolean;
  client_id: string;
  client_secret_configured: boolean;
  redirect_uri: string;
  source: "patient" | "settings" | "env" | "none";
  updated_at?: string | null;
  patient_id?: string | null;
  member_name?: string | null;
  oauth_connected?: boolean;
  oauth_connected_at?: string | null;
  account_linked?: boolean | null;
  last_sync_at?: string | null;
  last_sync_status?: string | null;
  last_sync_error?: string | null;
  last_sync_counts?: Record<string, number> | null;
};

export function getGoogleHealthSettings(idToken: string, patientId: string) {
  const q = encodeURIComponent(patientId);
  return apiGet<GoogleHealthSettingsStatus>(
    `/api/v1/settings/integrations/google-health?patient_id=${q}`,
    idToken,
  );
}

export function saveGoogleHealthSettings(
  idToken: string,
  body: {
    patient_id: string;
    client_id: string;
    client_secret?: string;
    redirect_uri?: string;
    enabled?: boolean;
  },
) {
  return apiPut<GoogleHealthSettingsStatus>(
    "/api/v1/settings/integrations/google-health",
    idToken,
    body,
  );
}

export function clearGoogleHealthSettings(idToken: string, patientId: string) {
  return apiDelete<GoogleHealthSettingsStatus>("/api/v1/settings/integrations/google-health", idToken, {
    patient_id: patientId,
  });
}

export function startGoogleHealthConnect(idToken: string, patientId: string) {
  return apiPost<{
    authorization_url: string;
    patient_id: string;
    member_name?: string | null;
    message: string;
  }>("/api/v1/integrations/google-health/connect", idToken, { patient_id: patientId });
}

export function syncGoogleHealth(idToken: string, patientId: string, days = 7) {
  return apiPost<{
    status: string;
    message?: string;
    written?: number;
    counts?: Record<string, number>;
    errors?: string[];
    member_name?: string | null;
    window_start?: string;
    window_end?: string;
  }>("/api/v1/integrations/google-health/sync", idToken, { patient_id: patientId, days });
}

export function getGoogleHealthConnectionStatus(idToken: string, patientId: string) {
  const q = encodeURIComponent(patientId);
  return apiGet<GoogleHealthSettingsStatus>(
    `/api/v1/integrations/google-health/status?patient_id=${q}`,
    idToken,
  );
}

export function syncAllGoogleHealth(idToken: string, days = 2) {
  return apiPost<{
    status: string;
    message?: string;
    synced?: number;
    members?: number;
    written?: number;
    results?: Array<{
      status?: string;
      patient_id?: string;
      member_name?: string | null;
      written?: number;
      message?: string;
      counts?: Record<string, number>;
      errors?: string[];
    }>;
  }>("/api/v1/integrations/google-health/sync-all", idToken, { days });
}

export type ResendSettingsStatus = {
  configured: boolean;
  enabled: boolean;
  from_email: string;
  api_key_configured: boolean;
  source: "settings" | "env" | "none";
  updated_at?: string | null;
};

export function getResendSettings(idToken: string) {
  return apiGet<ResendSettingsStatus>("/api/v1/settings/integrations/resend", idToken);
}

export function saveResendSettings(
  idToken: string,
  body: { api_key?: string; from_email: string; enabled?: boolean },
) {
  return apiPut<ResendSettingsStatus>("/api/v1/settings/integrations/resend", idToken, body);
}

export function clearResendSettings(idToken: string) {
  return apiDelete<ResendSettingsStatus>("/api/v1/settings/integrations/resend", idToken);
}

export type AccessSettings = { emails: string[] };

export function getAccessSettings(idToken: string) {
  return apiGet<AccessSettings>("/api/v1/settings/access", idToken);
}

export function saveAccessSettings(idToken: string, emails: string[]) {
  return apiPut<AccessSettings>("/api/v1/settings/access", idToken, { emails });
}

export type FamilyMember = {
  email: string;
  role: "owner" | "caregiver" | "viewer";
  status: string;
  uid?: string | null;
  locked?: boolean;
};

export function getMembers(idToken: string) {
  return apiGet<{ members: FamilyMember[] }>("/api/v1/settings/members", idToken);
}

export function addMember(idToken: string, email: string, role: "caregiver" | "viewer") {
  return apiPost<{ member: FamilyMember; members: FamilyMember[] }>(
    "/api/v1/settings/members",
    idToken,
    { email, role },
  );
}

export function removeMember(idToken: string, email: string) {
  return apiDelete<{ removed: string; members: FamilyMember[] }>("/api/v1/settings/members", idToken, {
    email,
  });
}

export type PatientProfile = {
  id: string;
  display_name: string;
  relationship: string;
  timezone: string;
  google_health_email?: string | null;
  notes?: string | null;
  family_id?: string;
  google_health_configured?: boolean;
  google_health_enabled?: boolean;
};

export function listPatients(idToken: string) {
  return apiGet<{ patients: PatientProfile[]; selected_hint?: string | null }>(
    "/api/v1/patients",
    idToken,
  );
}

export function createPatient(
  idToken: string,
  body: {
    display_name: string;
    relationship?: string;
    timezone?: string;
    google_health_email?: string;
    notes?: string;
  },
) {
  return apiPost<{ patient: PatientProfile; needs_token_refresh?: boolean; message: string }>(
    "/api/v1/patients",
    idToken,
    body,
  );
}

export function getPatient(idToken: string, patientId: string) {
  return apiGet<{ patient: PatientProfile }>(`/api/v1/patients/${encodeURIComponent(patientId)}`, idToken);
}

export function deletePatient(idToken: string, patientId: string) {
  return apiDelete<{
    deleted: string;
    display_name?: string;
    needs_token_refresh?: boolean;
    message: string;
  }>(`/api/v1/patients/${encodeURIComponent(patientId)}`, idToken);
}

export type MeasurementSummary = {
  patient_id: string;
  total: number;
  counts: Record<string, number>;
  latest: Record<
    string,
    { metric: string; value: unknown; unit?: string | null; timestamp?: string | null; source?: string | null }
  >;
  tiles: {
    heart?: string | null;
    hrv?: string | null;
    sleep?: string | null;
    spo2?: string | null;
    steps?: string | null;
  };
};

export function getMeasurementSummary(idToken: string, patientId: string) {
  return apiGet<MeasurementSummary>(
    `/api/v1/patients/${encodeURIComponent(patientId)}/measurements/summary`,
    idToken,
  );
}

export function listMeasurements(idToken: string, patientId: string, limit = 100) {
  return apiGet<{ patient_id: string; measurements: Array<Record<string, unknown>>; count: number }>(
    `/api/v1/patients/${encodeURIComponent(patientId)}/measurements?limit=${limit}`,
    idToken,
  );
}

export type HealthReport = {
  id: string;
  report_type?: string | null;
  period_key?: string | null;
  period_label?: string | null;
  title?: string | null;
  created_at?: string | null;
  created_by?: string | null;
  source?: string | null;
  observation_count?: number;
  filename?: string | null;
  byte_size?: number | null;
  status?: string | null;
  download_path?: string | null;
};

export function listReports(idToken: string, patientId: string, limit = 30) {
  return apiGet<{ patient_id: string; reports: HealthReport[]; count: number }>(
    `/api/v1/patients/${encodeURIComponent(patientId)}/reports?limit=${limit}`,
    idToken,
  );
}

export function generateReport(
  idToken: string,
  patientId: string,
  reportType: "daily" | "weekly" | "monthly" = "weekly",
) {
  return apiPost<{ patient_id: string; report: HealthReport; message: string }>(
    `/api/v1/patients/${encodeURIComponent(patientId)}/reports`,
    idToken,
    { report_type: reportType },
  );
}

export type ChatGptAnalysisPrompt = {
  patient_id: string;
  patient_label: string;
  generated_at: string;
  metrics_with_data: number;
  prompt: string;
  chatgpt_url: string;
  disclaimer: string;
};

export function getChatGptAnalysisPrompt(idToken: string, patientId: string) {
  return apiGet<ChatGptAnalysisPrompt>(
    `/api/v1/patients/${encodeURIComponent(patientId)}/analysis/chatgpt-prompt`,
    idToken,
  );
}

export type AnalyticsPoint = {
  t: string;
  day: string;
  v: number;
  unit?: string | null;
  n?: number;
};

export type PatientAnalytics = {
  patient_id: string;
  days: number;
  generated_at: string;
  series: Record<string, AnalyticsPoint[]>;
  stats: Record<
    string,
    { metric: string; count: number; latest: number; latest_at: string; min: number; max: number; avg: number }
  >;
  available: string[];
  disclaimer: string;
};

export function getPatientAnalytics(idToken: string, patientId: string, days = 14) {
  return apiGet<PatientAnalytics>(
    `/api/v1/patients/${encodeURIComponent(patientId)}/analytics?days=${days}`,
    idToken,
  );
}

export async function downloadReportPdf(
  idToken: string,
  patientId: string,
  reportId: string,
  filename?: string | null,
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/v1/patients/${encodeURIComponent(patientId)}/reports/${encodeURIComponent(reportId)}/download`,
    {
      headers: { Authorization: `Bearer ${idToken}`, Accept: "application/pdf" },
      cache: "no-store",
    },
  );
  if (!res.ok) {
    let detail = `Download failed (${res.status})`;
    try {
      const body = (await res.json()) as { detail?: unknown };
      detail = formatApiDetail(body.detail, detail);
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename || `${reportId}.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export type AlertSettings = {
  enabled: boolean;
  min_level: "attention" | "urgent";
  include_values: boolean;
  max_emails_per_day: number;
  muted_emails: string[];
  recipients: string[];
  email_ready: boolean;
};

export function getAlertSettings(idToken: string) {
  return apiGet<AlertSettings>("/api/v1/settings/alerts", idToken);
}

export function saveAlertSettings(
  idToken: string,
  body: Partial<Pick<AlertSettings, "enabled" | "min_level" | "include_values" | "muted_emails">>,
) {
  return apiPut<AlertSettings>("/api/v1/settings/alerts", idToken, body);
}

export function sendAlertTest(idToken: string) {
  return apiPost<{ result: { sent: number; failed: number; skipped: number } }>(
    "/api/v1/settings/alerts/test",
    idToken,
    {},
  );
}
