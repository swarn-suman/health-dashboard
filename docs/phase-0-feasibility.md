# Phase 0 feasibility summary

## Dependency list (production)

### Backend
fastapi, uvicorn, pydantic, pydantic-settings, httpx, firebase-admin, pandas, numpy, reportlab, cryptography, PyJWT, resend, python-multipart

### MCP
mcp, fastapi, uvicorn, pydantic, pydantic-settings, httpx, firebase-admin, cryptography, PyJWT

### Frontend
next, react, react-dom, firebase, recharts, typescript

### Infra
Docker Engine, Docker Compose, Caddy, Linux cron, Firebase Hosting/Auth/Firestore, Google Health API, Resend

## Implementation plan

1. Deployment configuration + local Compose validation (this change set)
2. Project foundation (Firestore models, full API surface)
3. Google Health / CSV sync after credential approval
4. Dashboard + analytics
5. PDF reports
6. MCP consent UI + hardening
7. Doctor sharing + Resend + cron on VM
8. Approved cloud cutover + restore test

## Unresolved blockers

1. **Owner approval** for GCP billing / static IP / any paid surface
2. **DNS domain** not provisioned (`YOURDOMAIN.com` placeholder)
3. **Firebase project** + service account not provided
4. **Google Health OAuth client** + linked Fitbit Air metric probe not completed → keep `GOOGLE_HEALTH_ENABLED=false`
5. **Interactive MCP consent UI** needed before issuing patient-bound tokens in production
6. **Legal review** for India patient data processed in US with Canada caregiver access
7. **Firestore location / Spark limits** must be confirmed before go-live
