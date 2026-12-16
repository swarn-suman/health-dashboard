# Privacy notes

This document records **engineering privacy assumptions**. It is **not** legal advice and does **not** claim compliance with Indian DPDP Act, Canadian PIPEDA, Quebec Law 25, or US frameworks.

## Data subjects and operators

| Role | Location | Access |
| --- | --- | --- |
| Patient (mother) | India | Wearable data subject |
| Caregiver | Canada | HTTPS access to dashboard/API |
| Application hosting | Google Cloud `us-central1` (USA) | Processing / storage |
| Email provider | Resend | Transactional email. Routine emails carry no health content. Health alert emails carry the abnormal reading by default; the owner can switch this off in Settings (then they only say to open the app) |
| Optional MCP clients | External LLM hosts | Only after OAuth consent + scopes |

## Cross-border processing

Patient health measurements originating from a person in **India** are processed and stored in the **United States** (`us-central1` / Google-managed Firestore). A caregiver in **Canada** accesses the system over HTTPS. External LLM providers (if a caregiver authorizes MCP) may process returned tool outputs in whatever region those providers use — **outside this project’s control**.

Before production:

1. Obtain **explicit patient consent** covering collection, US processing, caregiver access, report sharing, and optional MCP/LLM disclosure.
2. Document retention and deletion.
3. Provide consent withdrawal and secure deletion workflows.
4. Seek qualified counsel for Indian DPDP and Canadian/Quebec obligations.

## Controls implemented in software

- Firebase Authentication + patient-scoped authorization
- Firestore security rules (defense in depth; Admin SDK still needs app checks)
- Encrypted Google refresh tokens
- Separate MCP OAuth (never reuse Google tokens)
- Short-lived MCP access tokens, audience + scope checks, revocation
- Doctor share links: hashed tokens, expiry, revoke, access audit
- HTTPS via Caddy / Firebase
- No public report directories
- Cron/email idempotency
- Encrypted backups for report files

## Logging rule

Application logs must not include raw health measurement values. Use identifiers, counts, and statuses only.

## MCP / external LLMs

MCP access is optional. Default scopes are read-oriented (`health.read`, `reports.read`); `reports.create` is separate. Tool outputs may leave the trust boundary once returned to an external client. Users must understand that LLM providers are independent processors.

## Health alert emails

- Sent only to people who already have access to the data (owner, caregivers, viewers). The owner can mute individual addresses.
- Contents: patient name, what is outside the normal range, the reading and the limit (when "Include readings" is on), and a link. The PDF report is never attached; the link opens the Reports page, which builds it on the recipient's own device after sign-in.
- Alert history (`patients/{id}/alerts`) and the engine state (`alert_state/current`) are stored in Firestore under the existing member-read rules. Raw readings are never written to server logs.
