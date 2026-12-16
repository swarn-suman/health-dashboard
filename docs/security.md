# Security and threat model

This document describes the Phase 0 threat model for Family Health Monitor. It is an engineering analysis, **not** a certification of compliance with HIPAA, PIPEDA, Quebec Law 25, or Google CASA.

## Assets

| Asset | Sensitivity | Storage |
| --- | --- | --- |
| Wearable measurements (HR, HRV, SpO2, sleep, activity) | High | Firestore (patient-scoped) |
| Google OAuth refresh tokens | Critical | Firestore, encrypted at rest with `TOKEN_ENCRYPTION_KEY` |
| Firebase service account key | Critical | VM filesystem / secret mount; never in git or client |
| MCP token signing key | Critical | Secret env / file |
| PDF reports | High | Disk under `REPORT_STORAGE_PATH` |
| Doctor share tokens | High | Hash only in Firestore |
| Audit logs | Medium–High | Firestore `audit_logs` |
| Email addresses / account ids | Medium | Firestore |
| MCP access tokens | High | Short-lived; not persisted long-term on server beyond revoke lists |

## Trust boundaries

1. **Browser ↔ Firebase Auth / Frontend** — public internet; Firebase ID tokens.
2. **Frontend ↔ FastAPI** — HTTPS via Firebase Hosting + Caddy; Bearer Firebase ID token.
3. **FastAPI ↔ Google Health API** — Google OAuth access tokens derived from encrypted refresh tokens.
4. **FastAPI ↔ Firestore** — Admin SDK (bypasses security rules); app must enforce authz.
5. **MCP client ↔ MCP resource server** — HTTPS; MCP OAuth access tokens only.
6. **MCP AS ↔ user consent UI** — separate OAuth 2.1 authorization-code + PKCE flow.
7. **Cron ↔ job entrypoints** — localhost / internal network only; not publicly exposed.
8. **Doctor recipient ↔ share endpoint** — tokenized URL + verification gate.

## Actors

- Family caregiver (authenticated Firebase user)
- Patient (data subject; may or may not log in)
- Doctor / recipient (share-link holder)
- External MCP/LLM client (registered OAuth client)
- Google (identity + health data provider)
- Resend (email delivery)
- Attacker: external network, stolen device, malicious MCP client, curious co-tenant on shared e2-micro CPU (limited)

## Threats and controls

### T1 — Unauthorized access to health data

- **Threat:** Attacker calls API or MCP tools for another patient.
- **Controls:** Firebase token verification; patient membership checks on every repository method; MCP patient binding from token claims (never from LLM-supplied patient id); Firestore rules for direct client access (defense in depth); audit logs.

### T2 — Google refresh token theft

- **Threat:** Disk dump or log leak exposes Google refresh token.
- **Controls:** Encrypt tokens with application key; minimize logging; revoke on disconnect; RISC optional later; file permissions; non-root containers.

### T3 — MCP token confusion / token replay

- **Threat:** Reusing Google tokens or accepting tokens for wrong audience.
- **Controls:** Separate MCP issuer; audience (`resource`) validation; short TTL; scope checks; revocation list; PKCE on authorization code flow.

### T4 — Over-broad MCP exposure

- **Threat:** LLM client gains write or unrestricted filesystem/database access.
- **Controls:** Granular scopes (`health.read`, `reports.read`, `reports.create`); no exposure of secrets, refresh tokens, or raw Admin credentials; validated tool schemas; read-only default.

### T5 — Doctor share link leakage

- **Threat:** Link forwarded or indexed; long-lived open access.
- **Controls:** High-entropy tokens; store hashes; 72h default expiry; revoke; no robots indexing headers; no sensitive content in email; require verification before display; access audit.

### T6 — SSRF / injection via sync or import

- **Threat:** Malicious CSV or API payloads corrupt analytics or escape parsers.
- **Controls:** Strict CSV schema; typed normalizers; size limits; no `eval`; Pandas dtype enforcement; path traversal guards on report ids.

### T7 — Denial of service on e2-micro

- **Threat:** Concurrent PDF generation or large sync exhausts 1 GB RAM.
- **Controls:** One FastAPI worker; sequential PDF queue; Docker memory limits; rate limiting; pagination; cron off peak; healthchecks + restart policies; no heavy analytics in hot request paths.

### T8 — Email spam / duplicate notifications

- **Threat:** Cron retry sends duplicate health emails.
- **Controls:** Idempotency keys per period/recipient; delivery status records; bounded Resend retries.

### T9 — Accidental paid cloud spend

- **Threat:** Default balanced disk, wrong region, or public egress exceeds Always Free.
- **Controls:** Documented deployment checklist; no silent paid APIs; explicit approval gate before billable resources ([deployment.md](deployment.md)).

### T10 — Consent / deletion gaps

- **Threat:** Data retained after consent withdrawal.
- **Controls:** Consent flags; disconnection revokes Google tokens; deletion workflow for patient data + reports + shares; audit of deletions. Legal assessment still required for Law 25 claims.

### T11 — Supply chain / dependency risk

- **Threat:** Compromised npm/PyPI package.
- **Controls:** Pin versions; minimal dependency set; no AI provider SDKs; review MCP SDK upgrades (`mcp` package).

### T12 — Misconfigured CORS / open MCP

- **Threat:** Browser or world-readable MCP without auth.
- **Controls:** CORS allowlist; Caddy only exposes intended paths; MCP rejects unauthenticated calls with 401 + protected-resource metadata.

## Authentication summary

| Interface | Mechanism |
| --- | --- |
| Web UI | Firebase Authentication |
| Backend API | Verify Firebase ID token; map uid → patient roles |
| Google Health | OAuth 2.0 auth-code + PKCE; offline refresh; encrypted storage |
| MCP | OAuth 2.1 auth-code + PKCE; JWT or opaque tokens with introspection; audience + scope |
| Doctor share | Unpredictable token + recipient verification |
| Cron jobs | Not internet-facing; host-local invocation |

## Explicit non-claims

- Passing automated tests does not equal CASA / third-party security assessment completion.
- Private family use under Google Health’s 100-user unverified cap avoids public verification **for now**; expanding users requires Google OAuth verification and annual CASA (paid assessor).
- This threat model will be revisited after Phase 1 scaffolding and before production go-live.
