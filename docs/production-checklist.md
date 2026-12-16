# Production checklist

## Approvals

- [x] Owner approved Google Cloud billing account linkage — recorded 2026-12-10 (America/Toronto) via agent chat “approved”
- [x] Owner approved static external IP (may incur charges) — same approval
- [x] Owner confirmed deploy may proceed under Always Free e2-micro constraints (billing account required; alerts are not spend caps)
- [x] Owner confirmed Firebase remains on **Spark** (no silent Blaze upgrade)
- [x] Dedicated Firebase project `health-saket-baa5a` (Spark)
- [x] Firebase Hosting deployed (`https://health-saket-baa5a.web.app`)
- [x] Custom domain `health.saketsuman.com` moved to `health-saket-baa5a`
- [x] Firebase Auth enabled on `health-saket-baa5a`
- [x] Firestore rules deployed on `health-saket-baa5a`
- [ ] Owner approved any Firestore export bucket (storage costs)
- [ ] Owner approved enabling `GOOGLE_HEALTH_ENABLED` (if ready)
- [ ] Owner approved Resend production sending domain

### Still required before `./scripts/deploy.sh` on a real VM

These are not approvals — they are missing inputs in this agent environment:

1. Production `DOMAIN` (not `YOURDOMAIN.com` / `localhost`)
2. Authenticated `gcloud` access to the target GCP project in `us-central1`
3. Firebase project id + Admin service account file
4. Production `.env` secrets (`TOKEN_ENCRYPTION_KEY`, `MCP_TOKEN_SIGNING_KEY`, Resend if email is enabled)
5. DNS control for `api` / `mcp` / Firebase `health` hostnames

## Infrastructure

- [ ] Project in `us-central1`
- [ ] e2-micro, Ubuntu 24.04 LTS
- [ ] 30 GB **Standard** persistent disk
- [ ] Static IP reserved and attached
- [ ] UFW: SSH (restricted), 80, 443 only
- [ ] Docker Engine + Compose plugin installed via `scripts/install-docker.sh`
- [ ] Swap **not** treated as capacity planning for RAM

## DNS / TLS

- [ ] `api` A record → VM IP
- [ ] `mcp` A record → VM IP
- [ ] `health` Firebase custom domain verified
- [ ] Caddy certificates issued
- [ ] Firebase Hosting HTTPS OK

## Application

- [ ] `.env` filled; not committed
- [ ] `TIMEZONE=Asia/Kolkata`
- [ ] Firebase Admin credential mounted read-only
- [ ] `TOKEN_ENCRYPTION_KEY` and `MCP_TOKEN_SIGNING_KEY` high entropy
- [ ] Backend `/health` and `/ready` OK
- [ ] MCP `/health` and OAuth discovery OK
- [ ] Frontend calls `NEXT_PUBLIC_API_BASE_URL` only (no secrets)
- [ ] Firestore rules deployed
- [ ] Backend patient authorization verified (Admin SDK bypasses rules)

## Security / privacy

- [ ] Explicit patient consent captured
- [ ] Caregiver roles configured
- [ ] Cross-border processing disclosed (India patient data → US processing; Canada access)
- [ ] External LLM/MCP access disclosed separately with scopes
- [ ] Audit logging enabled
- [ ] Report links expire (default 72h) and revoke works
- [ ] No public report directory
- [ ] Logs scrubbed of measurement values (`LOG_HEALTH_VALUES=false`)

## Operations

- [ ] Cron installed with `CRON_TZ=Asia/Kolkata`
- [ ] Daily/weekly/monthly locks verified (no overlap)
- [ ] Backup script dry-run OK
- [ ] Restore tested on non-prod copy
- [ ] Rollback tag recorded after first successful deploy
- [ ] Resource usage under ~384+192+96 MB container budgets observed

## Explicit non-claims

- [ ] No claim of legal compliance without counsel review
- [ ] No claim that billing budgets/alerts are hard caps
- [ ] No claim Google Health metrics exist until live probe passes
