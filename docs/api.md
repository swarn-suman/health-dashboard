# Backend API outline

Base URL (production): `https://api.YOURDOMAIN.com`

Authentication: `Authorization: Bearer <Firebase ID token>` on protected routes.

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/health` | no | Liveness |
| GET | `/ready` | no | Readiness + config gate |
| GET | `/api/v1/meta` | no | Non-sensitive service metadata |
| GET | `/api/v1/patients/{id}/reports` | yes | List generated PDF reports |
| POST | `/api/v1/patients/{id}/reports` | yes | Generate daily/weekly/monthly PDF on demand |
| GET | `/api/v1/patients/{id}/reports/{reportId}/download` | yes | Download report PDF |
| GET | `/api/v1/patients/{id}/analysis/chatgpt-prompt` | yes | Observation-only prompt for ChatGPT (copy/paste) |
| GET | `/api/v1/patients/{id}/analytics?days=14` | yes | Daily chart series + stats for heart/sleep/vitals |
| * | `/api/v1/...` | yes | Patient-scoped application APIs (expanded in later phases) |

Google Health callback (when enabled):

- `GET /api/v1/integrations/google-health/callback`

Doctor share routes must never list all reports publicly and must verify recipient access before returning PDF bytes.
