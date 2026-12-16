# Architecture

Family Health Monitor is a private, single-family (initially single-patient) health observation platform. It collects wearable measurements through the **Google Health API**, stores history in **Cloud Firestore**, runs **deterministic Python analytics**, generates **PDF reports**, shares reports with a doctor under controlled links, and optionally exposes authorized data through an independent **OAuth-protected MCP server**.

The product must function fully without any LLM provider.

## Design principles

1. **No diagnostic claims** — present observations, baselines, and trends only.
2. **Patient isolation** — every data path is authorized at patient scope.
3. **Two OAuth systems, never mixed** — Google OAuth for wearable access; MCP OAuth for external LLM clients.
4. **e2-micro first** — one FastAPI worker, one MCP process, Caddy, sequential PDFs, bounded concurrency.
5. **Fallback without fabrication** — CSV import for testing and for API-unavailable metrics; never invent wearable readings.
6. **No prohibited infrastructure** — no Redis, PostgreSQL, Elasticsearch, Kubernetes, Cloud Run, Cloud Functions, Cloud Scheduler, or Cloud Tasks.

## High-level components

```text
                    ┌──────────────────────────────┐
                    │     Firebase Hosting         │
                    │  Next.js static / SSR build  │
                    └──────────────┬───────────────┘
                                   │ HTTPS (Firebase Auth ID tokens)
                                   ▼
┌──────────────┐         ┌─────────────────────────┐         ┌──────────────────┐
│ Google Health│◄─OAuth──│  FastAPI backend        │────────►│ Cloud Firestore  │
│ API (cloud)  │  sync   │  auth, sync, analytics  │         │  patient data    │
└──────────────┘         │  reports, sharing, mail │         └──────────────────┘
                         └───────────┬─────────────┘
                                     │ shared repos / storage path
                         ┌───────────▼─────────────┐
                         │  MCP Streamable HTTP    │
                         │  OAuth resource server  │
                         └───────────┬─────────────┘
                                     │
                         ┌───────────▼─────────────┐
                         │  MCP Authorization      │
                         │  Server (OAuth 2.1)     │
                         │  consent + token issue  │
                         └─────────────────────────┘

External:
  Resend API  ←── email notifications
  Caddy       ←── TLS termination for API + MCP on GCE e2-micro
  cron        ←── America/Montreal scheduled jobs (sync/report/email)
```

## Runtime topology (production)

| Process | Host | Role | Memory budget (initial) |
| --- | --- | --- | --- |
| Caddy | GCE e2-micro | TLS, reverse proxy | ~32–64 MB |
| FastAPI (1 Uvicorn worker) | Docker on e2-micro | App API, sync orchestration, PDF generation | ~256–384 MB hard limit |
| MCP server (1 process) | Docker on e2-micro | Streamable HTTP tools | ~128–192 MB hard limit |
| Frontend | Firebase Hosting | UI | off-VM |
| Firestore | Google managed | Primary datastore | off-VM |
| Cron | host crontab | Schedule sync/report/email (`Asia/Kolkata`) | negligible |

**Locations:** patient in India; caregiver access from Canada; compute/Firestore in `us-central1` (USA). Frontend on Firebase Hosting only — not on the VPS.

PDF generation is **sequential** and must not run inside unbounded request fan-out. Heavy analytics for scheduled reports run from cron jobs, not from interactive HTTP handlers when avoidable.

## Frontend

Next.js (TypeScript/React) with Recharts.

Routes (per requirements):

- `/login` — Firebase Authentication
- `/dashboard` — day summary, sync time, RHR/HRV/SpO2/sleep/activity, trends, completeness
- `/measurements` — metric + date filters, units, missing vs zero
- `/sleep` — duration, sessions, consistency, stages when available
- `/cardiovascular` — RHR, HRV, heart rate, SpO2 trends
- `/reports` — daily/weekly/monthly/custom/90-day + PDF download
- `/doctor-sharing` — create/expire/revoke links + access history
- `/settings` — account, consent, Google Health link, sync, prefs, MCP clients

Frontend talks only to the FastAPI backend (and Firebase Auth). It never holds Google refresh tokens or MCP signing keys.

## Backend (FastAPI)

Modules map to the required repository layout:

| Area | Responsibility |
| --- | --- |
| `integrations/google_health/` | OAuth (PKCE), client, sync, normalizer |
| `analytics/` | Deterministic stats (baseline, RHR, HRV, SpO2, sleep, HR, cardio load, correlations, anomalies) |
| `reporting/` | Daily/weekly/monthly/custom + charts + ReportLab PDF |
| `notifications/` | Resend client, templates, idempotent dispatcher |
| `security/` | Firebase token verification, permissions, encryption, audit |
| `sharing/` | Doctor report tokens (hashed), access control |
| `database/` | Firestore client + repositories |
| `scheduler/` | Cron-invoked job entrypoints (not Cloud Scheduler) |

Authorization: Firebase ID tokens on user APIs; every repository call enforces patient membership. Firebase Admin **bypasses** Firestore Security Rules — application-layer checks are mandatory.

## Data model (Firestore)

Patient-scoped collections (see requirements §7):

- `users/{uid}`
- `patients/{patientId}`
- `patients/{patientId}/integrations/{integrationId}`
- `patients/{patientId}/measurements/{measurementId}`
- `patients/{patientId}/daily_summaries/{date}`
- `patients/{patientId}/sleep_sessions/{sessionId}`
- `patients/{patientId}/activity/{activityId}`
- `patients/{patientId}/observations/{observationId}`
- `patients/{patientId}/reports/{reportId}`
- `patients/{patientId}/symptoms/{symptomId}`
- `patients/{patientId}/doctor_shares/{shareId}`
- `audit_logs/{logId}`

Measurement fields: source, metric, value, unit, timestamp, timezone, device, data quality, sync timestamp, original source id.

PDFs live under `REPORT_STORAGE_PATH` on disk (or volume), never as Firestore blobs. Report metadata (path, hash, period, type) is stored in Firestore.

## Google Health integration

As of **2026-11-02**, the legacy Fitbit Web API and Fitbit OAuth endpoints are **turned off**. Server-side wearable access must use the **Google Health API** (`https://health.googleapis.com`).

Details, scopes, metric mapping, and blockers: [google-health-integration.md](google-health-integration.md).

CSV import is a first-class fallback for local tests and for metrics that the API cannot supply for the linked device/region.

## Analytics

Pure Python + Pandas/NumPy. No ML models. Observations include supporting measurements, period, sample count, data-quality qualification, and limitation text. Minimum sample thresholds gate trend claims.

## MCP server

Separate Docker service using the official Python package `mcp` (Streamable HTTP). The MCP process is an OAuth **resource server**. A companion authorization server (implemented in-project, backed by Firestore) issues short-lived access tokens after explicit user consent. Google tokens are never reused as MCP tokens.

Tools (inputs validated; patient id derived from auth context only):

1. `get_health_summary`
2. `get_metric_history`
3. `analyze_trends`
4. `analyze_sleep`
5. `analyze_recovery`
6. `analyze_correlations`
7. `compare_periods`
8. `get_data_quality`
9. `generate_health_report`
10. `get_report`

Scopes: `health.read`, `reports.read`, `reports.create` (create separately authorized).

## Doctor sharing

High-entropy random tokens; store **hashes only**; default expiry 72 hours; revocation; access audit; no public directory; emails contain no sensitive health content; recipient verification before report content is shown.

## Email and scheduling

Resend API only (no SMTP). Cron on the VM uses `America/Montreal`. Jobs are idempotent (report id / notification fingerprint) so retries do not duplicate PDFs or emails.

## Repository structure adjustment

Instructions named the root `family-health-monitor/`. This repository is already `family-health`, so the project root **is** the repository root. All other directories follow the mandated tree.

## Non-goals

- Replacing clinician judgment
- Mandatory AI analysis
- Multi-tenant SaaS scale beyond family use (unverified Google Health apps are capped at 100 users — acceptable here)
- Paid Google Cloud resources without explicit approval
