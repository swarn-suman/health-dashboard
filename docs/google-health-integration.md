# Google Health API feasibility

**Status:** Feasible for a private family app, with **account provisioning and live metric verification still required** before production sync code is enabled against real patient data.

**Critical platform change:** As of **2 November 2026**, the legacy **Fitbit Web API and Fitbit OAuth endpoints are turned off**. New integrations must use the **Google Health API**.

Primary references:

- https://developers.google.com/health
- https://developers.google.com/health/setup
- https://developers.google.com/health/migration/api-specifications
- https://developers.google.com/health/app-verification
- https://developers.google.com/health/rate-limits

## Which API to use

| Option | Verdict for this project |
| --- | --- |
| Fitbit Web API | **Unavailable** after 2026-11-02 |
| Health Connect (Android on-device) | Wrong architecture (needs phone-local app; not S2S) |
| Google Fit REST API | Deprecated / not the target |
| **Google Health API** | **Required** — cloud S2S, OAuth 2.0, Fitbit + Pixel Watch data |

Base URL: `https://health.googleapis.com` (v4).

## Access prerequisites

1. Google Cloud project with **billing account** linked (required for Google Cloud / API enablement).
2. Enable **Google Health API**.
3. Create OAuth 2.0 **Web Server** client; set production redirect URI to this app’s callback.
4. Configure OAuth consent screen; add **test users** (patient + caregiver Google accounts) while status is Testing.
5. Select only needed scopes on the Data Access page.
6. Before consent in our app, the patient must open the **Google Health mobile app**, sign in with Google, and link/create a Google Health profile (Fitbit account migration if applicable).
7. After token exchange, call `GET https://health.googleapis.com/v4/users/me/identity` and handle `ACCOUNT_NOT_LINKED`.

**Unresolved until operator action:** confirmed linked Fitbit Air on the mother’s Google account.

OAuth **Client ID / Client secret** do **not** need to live in the VM `.env`. Prefer saving them later in the app **Settings → Google Health** UI (encrypted in Firestore via Admin SDK). Env vars remain an optional bootstrap fallback.

## OAuth scopes (planned read-only)

Full scope prefix: `https://www.googleapis.com/auth/googlehealth.`

| Need | Google Health scope |
| --- | --- |
| Heart rate, RHR, HRV, SpO2, temperature, respiratory | `health_metrics_and_measurements.readonly` |
| Sleep sessions / stages | `sleep.readonly` |
| Steps, activity, energy, exercises | `activity_and_fitness.readonly` |
| Profile (optional, units/identity helpers) | `profile.readonly` |

Do **not** request write scopes for v1 of this product.

Example authorization query shape (from Google docs):

```text
https://accounts.google.com/o/oauth2/v2/auth
  ?client_id=...
  &redirect_uri=...
  &response_type=code
  &access_type=offline
  &scope=https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly
         https://www.googleapis.com/auth/googlehealth.sleep.readonly
         https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly
```

Implementation requirements: authorization-code flow, **state**, **PKCE** where supported by Google’s web flow libraries, server-side code exchange, encrypted refresh-token storage, expiry handling, revocation, read-only permissions, incremental sync, duplicate detection, bounded backoff, sync audit records.

### Refresh token caveat (Testing mode)

While the OAuth consent screen publishing status is **Testing**, Google-issued **refresh tokens expire after 7 days**. For a durable family deployment, the app eventually needs **In Production** publishing status. That does **not** automatically require serving >100 users, but moving out of Testing has UX/verification implications for restricted scopes — track as an operational blocker for long-lived unattended sync.

## Data types mapped to product metrics

| Product metric | Google Health `dataType` | Notes |
| --- | --- | --- |
| Heart rate | `heart-rate` | Intraday via `list` |
| Resting heart rate | `daily-resting-heart-rate` | Daily rollup |
| HRV | `daily-heart-rate-variability`, `heart-rate-variability` | Overnight / RMSSD-oriented |
| SpO2 | `daily-oxygen-saturation`, `oxygen-saturation` | Stricter invalid-sample filtering than legacy Fitbit API |
| Sleep | `sleep` | Stages when device provides them |
| Steps / activity | `steps`, `active-zone-minutes`, `exercise`, etc. | Activity indicators |
| Skin temperature variation | `daily-sleep-temperature-derivations` | Region-dependent |
| Breathing rate | Covered under health metrics bundle (device-dependent) | Confirm live |

Endpoints pattern: `list`, `rollUp`, `dailyRollUp` under `/v4/users/{user|me}/...` rather than dozens of Fitbit-shaped URLs.

## Fitbit Air device expectations

Public Fitbit Air specs / Google Health help indicate the device can track:

- 24/7 heart rate
- Resting heart rate
- HRV (typically requires sufficient quality sleep)
- SpO2 (red/IR sensors; **not available in all countries**; not for medical diagnosis)
- Sleep duration and stages (light/deep/REM) via Google Health app
- Skin temperature variation (market-dependent)
- Breathing rate
- Activity (steps, AZM, calories, distance)

**Do not assume** every UI metric in the Google Health app is exposed, populated nightly, or permitted in the patient’s region. Live verification after OAuth is mandatory. Missing metrics → CSV fallback or “unavailable” UI — never fabricated values.

## Quotas and cost

Default Google Health API rate limits (project-level) are far above single-patient needs:

- ~86.4M requests/day per project
- 120,000 requests/minute per project
- 300 requests/minute per user

No separate per-request Google Health API price was published in the reviewed docs; cost risk is mainly **Google Cloud project billing**, OAuth verification, and optional **CASA** assessment if expanding beyond the unverified user cap.

## App verification and user caps

- Unverified apps: **max 100 users**; test users must be allowlisted.
- Most Google Health scopes are **restricted**.
- Public / >100 users: OAuth app verification + annual third-party **CASA** security assessment (assessor fees commonly cited roughly **USD 500–4,500**, paid to the assessor — **requires explicit approval** before starting).

For a private mother/caregiver deployment, staying within the 100-user Testing/unverified envelope is the intended path unless the owner chooses otherwise.

## CSV import fallback

Required for:

- Local development without Google credentials
- Automated tests (synthetic data only; never mixed with real patient ids)
- Metrics confirmed unavailable via API for this device/region

CSV schema will be documented in Phase 2 alongside the normalizer. Source field must distinguish `google_health` vs `csv_import`.

## App flow (implemented)

| Step | What it does |
| --- | --- |
| Settings → save Client ID/secret + Enable | Stores encrypted OAuth **app** credentials per family member |
| **Connect Google** | PKCE OAuth; callback stores encrypted **user** refresh token |
| **Sync now** | Pulls ~7 days of heart rate, RHR, HRV, SpO2, sleep, steps into Firestore |

Redirect URI must match exactly:

`https://api.saketsuman.com/api/v1/integrations/google-health/callback`

OAuth requests **only** Google Health read scopes (metrics, sleep, activity). Do not enable
`drive.file` or other non-Health scopes on the same consent request — Google returns
`invalid_request` / “scopes that cannot be requested together”. Our Connect flow also
omits `include_granted_scopes` so older Drive/Fit grants are not merged into the token.

## Open verification checklist

- [ ] GCP project created; billing account approved by owner
- [ ] Google Health API enabled
- [ ] OAuth client + redirect URI configured
- [ ] Test users added (caregiver + patient emails)
- [ ] Patient linked Fitbit Air in Google Health app
- [ ] Settings: credentials saved + Enable + Connect Google succeeded
- [ ] Sync now returns measurements (or empty window / already imported)
- [ ] `users.getIdentity` succeeds (not `ACCOUNT_NOT_LINKED`)
- [ ] Probe reads for RHR, HRV, SpO2, sleep, steps over 7–14 days
- [ ] Document any empty metric as unavailable
- [ ] Decide Testing vs Production publishing for refresh-token lifetime
