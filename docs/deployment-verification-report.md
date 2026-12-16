# Deployment verification report

**Authoring date:** 2026-12-10 (America/Toronto)  
**Environment under test:** local Docker Compose on the agent VM  
**Production GCP deploy:** **not executed** (billing/DNS/secrets approval required)

## What was verified locally

| Check | Result | Evidence |
| --- | --- | --- |
| `docker compose config` | PASS | Parsed production + local override |
| Backend image build | PASS | `family-health-backend:local` |
| MCP image build | PASS | `family-health-mcp:local` |
| Backend `/health` | PASS | `{"status":"ok","service":"backend"}` |
| Backend `/ready` | PASS | `timezone=Asia/Kolkata`, `google_health_enabled=false` |
| MCP `/health` | PASS | `{"status":"ok","service":"mcp-server"}` |
| MCP OAuth discovery | PASS | protected-resource + authorization-server metadata |
| MCP tools/list with JWT | PASS | 10 tools listed |
| MCP patient isolation | PASS | Client-supplied `patient_id` ignored; token patient used |
| Container memory limits | PASS | backend ~50MiB / 384MiB; mcp ~58MiB / 192MiB |
| Caddyfile validate | PASS | `caddy validate` → Valid configuration |
| Backend unit tests | PASS | 3 passed |
| Frontend static export | PASS | Next.js `output: "export"` → `frontend/out` (12 routes) |
| Caddy production TLS | NOT RUN | Needs real DNS + DOMAIN |
| Firebase Hosting live deploy | PASS | Dedicated project `health-saket-baa5a` → `https://health-saket-baa5a.web.app` (2026-12-10) |
| Firestore rules deploy | PASS | Deployed to `health-saket-baa5a` (2026-12-10) |
| Firebase Auth E2E | NOT RUN | Needs credentials |
| Firestore rules live | NOT RUN | Needs project |
| Google OAuth callback | NOT RUN | Intentionally disabled |
| MCP interactive consent UI | PARTIAL | Token binding enforced; UI pending |
| Resend email | NOT RUN | Needs API key approval |
| Cron on e2-micro | NOT RUN | Needs VM |
| Backup/restore on VM | NOT RUN | Scripts present |
| Production resource usage on 1 GB VM | NOT RUN | Local host has more RAM than e2-micro |

## Explicit statement

Local Compose validation and static frontend export succeeded. **Production deployment has not been performed.**

Owner chat approval for billing / Always Free cutover was recorded **2026-12-10 (America/Toronto)**. The agent environment still lacks a real `DOMAIN`, `gcloud` authentication, Firebase project credentials, and production secrets, so no GCP VM or DNS changes were made.

## Go-live blockers

See [production-checklist.md](production-checklist.md) and [phase-0-feasibility.md](phase-0-feasibility.md).
