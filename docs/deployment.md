# Deployment guide (Google Cloud e2-micro)

**Status:** Configuration and local Compose validation are implemented in-repo. **Owner billing / Always Free cutover approval was recorded 2026-12-10 (America/Toronto).** Live VM provisioning is still blocked on missing production inputs (domain, `gcloud` auth, Firebase project, secrets) — not on policy approval. This document does **not** claim that production is live.

## Final topology

| Component | Where |
| --- | --- |
| Frontend | Firebase Hosting → `https://health.YOURDOMAIN.com` |
| Auth | Firebase Authentication |
| Database | Cloud Firestore (Spark) |
| Backend | Docker on GCE e2-micro (`us-central1`) |
| Analysis | In-app **Analyze with ChatGPT** (copy prompt + open ChatGPT; no MCP process) |
| Reverse proxy | Caddy (only public ports 80/443) |
| Email | Resend API |
| Scheduling | Linux cron `CRON_TZ=Asia/Kolkata` |
| PDF storage | Encrypted volume on the VM |

Public endpoints:

- `https://api.YOURDOMAIN.com` → backend:8000
- `https://health.YOURDOMAIN.com` → Firebase Hosting

Internal only: FastAPI `8000`. The MCP container was removed to free e2-micro memory.

## Billing restriction (read carefully)

Always Free e2-micro usage still **requires an active Google Cloud billing account**.

Always Free (verify current Google docs before deploy):

- 1 non-preemptible `e2-micro` in `us-central1` / `us-west1` / `us-east1`
- 30 GB-months **standard** persistent disk (not balanced/SSD)
- 1 GB/month outbound from North America (excluding China/Australia) on the Compute Free Tier allowance

Not covered / commonly billed:

- External static IPv4 while attached
- Disks other than standard PD, wrong region, extra VMs
- Egress above Free Tier
- Firebase Blaze features if you leave Spark
- Google OAuth CASA assessor fees if you expand beyond unverified caps

**Do not enable paid services or upgrade Firebase to Blaze without explicit authorization.**  
**A billing alert is not a spending cap.**

## DNS

| Record | Name | Target |
| --- | --- | --- |
| A | `api` | VM static external IP |
| Firebase custom domain | `health` | per Firebase Hosting instructions (A/AAAA/TXT as shown in console) |

Propagation: minutes to 48h. Caddy obtains Let’s Encrypt certificates after DNS points correctly to the VM. Firebase verifies domain ownership before issuing certs for `health`.

## Server preparation (manual — approval required)

1. Create Google Cloud project; link billing **with approval**.
2. Enable Compute Engine API.
3. Reserve a static external IP in `us-central1`.
4. Create `e2-micro`, Ubuntu 24.04 LTS, **30 GB Standard PD**, region `us-central1`.
5. Attach the static IP.
6. SSH harden (key-only), install updates.
7. Run `sudo ./scripts/install-docker.sh`.
8. Configure UFW: allow OpenSSH (preferably from trusted IPs), TCP 80, TCP 443. **Deny 8000 publicly.**
9. Configure DNS A record for `api`.
10. Clone this private repository to `/opt/family-health`.
11. Copy `.env.example` → `.env`, set secrets, `DOMAIN`, `TIMEZONE=Asia/Kolkata`, and
    `ALLOWED_EMAILS` (comma-separated Google accounts that may sign in).
12. Seed the Firebase Admin SDK JSON into the Docker secrets volume (must be readable by
    non-root container users — do **not** leave the file mode `0400` root-only):

    ```bash
    # On your laptop: copy the key to the VM, then on the VM:
    ./scripts/seed-firebase-secret.sh /tmp/firebase-sa.json
    shred -u /tmp/firebase-sa.json
    ```

    The script writes `family-health-monitor_firebase_secrets:/run/secrets/firebase-service-account.json`
    with mode `0444` so backend (uid 10001) can read it.
13. Run `./scripts/deploy.sh`.
14. Deploy frontend with Firebase Hosting (below).
15. Install `infrastructure/cron/family-health.crontab`.

## Docker Compose

File: `infrastructure/docker-compose.yml`

- Services: `backend`, `caddy` (MCP removed)
- Internal Docker network
- Memory limits: backend 512MB, Caddy 96MB
- Log rotation (`json-file` max-size/max-file)
- Healthchecks + `restart: unless-stopped`
- Persistent volumes: reports, backups, Caddy data
- Backend port **not** published in production Compose

Local validation (no TLS/DNS):

```bash
docker compose -f infrastructure/docker-compose.yml \
  -f infrastructure/docker-compose.local.yml up --build -d
FHM_LOCAL=1 ./scripts/healthcheck.sh
```

## Caddy

File: `infrastructure/Caddyfile`

- Automatic HTTPS
- Security headers for the API host
- Request body size limits

## Firebase Hosting (frontend)

Dedicated project: **`health-saket-baa5a`** (separate from personal `saket-suman` / `saketsuman.com`). Spark only.

Default Hosting URL: `https://health-saket-baa5a.web.app`  
Custom domain: `https://health.saketsuman.com`

```bash
cd ~/family-health
git pull

cd frontend
cp .env.example .env.local
npm ci
npm run build

cd ../infrastructure/firebase
rm -rf out && cp -R ../../frontend/out ./out
cp .firebaserc.example .firebaserc
firebase use health-saket-baa5a
firebase deploy --only hosting --project health-saket-baa5a
```

### Deploy the doctor report, clinical log and PWA (Firebase side only)

These features run entirely in the browser against Firestore. **The e2-micro needs no redeploy** for them; keep its 5-minute sync running as is.

On your Mac (logged in with `firebase login`, Node 20+; Java only if you run the rules tests):

```bash
cd ~/family-health
git fetch origin
git checkout cursor/cardiac-doctor-report-e2e8   # or main once the stacked PRs are merged
git pull --ff-only

./scripts/deploy-firebase-hosting.sh
```

By default the script builds the static export, deploys **Firestore rules, Firestore indexes and Hosting**, then checks that `/sw.js` is served with `Cache-Control: no-cache`, `/manifest.webmanifest` has the manifest content type, and `/clinical/` and `/reports/` return 200. Variants:

```bash
./scripts/deploy-firebase-hosting.sh hosting             # web app only
./scripts/deploy-firebase-hosting.sh firestore:rules     # rules only
RUN_RULES_TESTS=1 ./scripts/deploy-firebase-hosting.sh   # emulator rules tests first
SITE_URL=https://health.saketsuman.com ./scripts/deploy-firebase-hosting.sh
```

The new rules are required: without them the Clinical page cannot save profile data or BP and symptom entries (`clinical/profile` and `clinical_events`, owner/caregiver writes only).

After deploying:

1. Firebase console > Firestore > Indexes: the `measurements` composite index (metric, timestamp desc) must say **Enabled**, otherwise report generation fails with a "requires an index" error.
2. Open the site, sign in, open **Clinical** (top bar) and fill in heart history, medicines and targets. Log a few BP readings.
3. **Reports** > Doctor report > choose a period > Generate. A PDF downloads; check the watermark and the report ID in the footer.
4. Install the app: Chrome on Android shows an Install button in the app (or the browser menu); on iPhone use Safari > Share > Add to Home Screen. After a new deploy, close and reopen the installed app once to pick up the new version.

Rollback: Firebase console > Hosting > Release history > Roll back (Hosting), and `git checkout <previous commit> -- infrastructure/firebase/firestore.rules` then `./scripts/deploy-firebase-hosting.sh firestore:rules` for rules.

### Empty resting heart rate / HRV / SpO2 charts

Daily summary points (resting heart rate, HRV, SpO2) were being dropped by the parser. After deploying the fix, backfill and check on the e2:

```bash
cd /opt/family-health && git pull && ./scripts/deploy.sh
# then in the app: Dashboard > Sync now (7-day window), or check what Google returns and what is stored:
docker compose -f infrastructure/docker-compose.yml exec -T backend \
  python -m app.integrations.google_health.diagnose all 7
```

The diagnose output lists, per Google data type, how many points came back, how many parsed, the date range and the field names. It never prints health values. A type with `google_points=0` means Google has no value for that day (for example no sleep was recorded), not a bug.

### Health alert emails (needs an e2 redeploy)

Alerts run on the e2 right after each 5-minute sync, so unlike the report and PWA they need the backend updated. No new Firebase rules, indexes or hosting changes beyond the normal frontend deploy.

```bash
# on the e2
cd /opt/family-health && git pull && ./scripts/deploy.sh
```

Then, in the app (owner):

1. **Settings > Resend**: save the API key and from-address and enable it (alerts use the same Resend account).
2. **Settings > Health alerts by email**: leave on, choose "everything outside normal" or "urgent only", and press **Send me a test alert**.
3. Everyone who can sign in (owner, caregiver, viewer) receives alerts. Mute addresses individually there.

Preview what would be sent for a patient without emailing anyone or saving state:

```bash
docker compose -f infrastructure/docker-compose.yml exec -T backend \
  python -m app.alerts.runner <patient_id> --dry-run --force-daily
```

What is checked: heart rate sustained high or low for about 15 minutes (night limits are lower), daily resting heart rate against the limit and against the person's own 14-day median, HRV drop, low oxygen, short sleep, blood pressure entries (crisis, high, low) and logged symptoms (chest pain, fainting and similar are always urgent). Limits start from healthy-adult values and are replaced by the doctor targets saved on the Clinical page. Repeat emails are held back: 12 hours for "needs attention", 3 hours for urgent, and sooner only if a reading gets worse. A cap of 60 emails a day protects the Resend free tier (100 a day).

Limit: the 5-minute sync does not store intraday readings, so live heart-rate alerts use the last 40 minutes fetched in memory at each cycle; nothing extra is written to Firestore.

### Move custom domain from the old project

1. In old project `saket-suman` → Hosting → remove `health.saketsuman.com` from site `saket-health` (if still attached).
2. In new project `health-saket-baa5a` → Hosting → Add custom domain → `health.saketsuman.com`.
3. Keep/update DNS records Firebase shows until status is Connected.

Also enable on `health-saket-baa5a`:
- Authentication (Google)
- Firestore (choose location; production mode; Spark)

Then deploy rules:

```bash
cd /opt/family-health/infrastructure/firebase
# Or from a laptop checkout:
# cd ~/family-health/infrastructure/firebase
firebase deploy --only firestore:rules --project health-saket-baa5a
```

Do **not** put Admin SDK secrets in `NEXT_PUBLIC_*` variables. Skip Analytics unless you intentionally want it.

`api.saketsuman.com` is **not** Firebase — it points at the GCE VM.

## Google Health

Prefer configuring OAuth in the app (**Settings → Google Health credentials by member**) rather than setting `GOOGLE_HEALTH_ENABLED=true` in the VM `.env`. Env vars remain an optional bootstrap fallback.

### Deploy + enable sync (current)

1. **VM (API):**
   ```bash
cd /opt/family-health
git pull origin cursor/google-health-sync-c756
./scripts/deploy.sh
   ```
   (On this VM the repo lives at `/opt/family-health`, not `~/family-health`.)
2. **Hosting (UI):** on your Mac, pull the same branch and run `./scripts/deploy-firebase-hosting.sh`.
3. **GCP OAuth client** (Web application):
   - Authorized redirect URI (exact):
     `https://api.saketsuman.com/api/v1/integrations/google-health/callback`
   - JavaScript origins may stay empty (server-side callback).
   - Enable **Google Health API** on the same GCP project.
   - OAuth consent screen: add family Google accounts as **test users** while status is Testing.
4. **Google Health app:** each person must link Fitbit / Google Health on their phone before API data appears.
5. **In the app (Settings):**
   1. Choose the family member.
   2. Paste **Client ID** + **Client secret** (redirect URI should already match).
   3. Check **Enable Google Health sync**.
   4. **Save**.
   5. Click **Connect Google** and sign in as **that member’s** Google account (not necessarily the caregiver login).
   6. After redirect back to Settings, click **Sync now**.

Saving credentials alone does **not** sync. You must Connect (user OAuth tokens) then Sync now.

Verify API after deploy:

```bash
curl -sS https://api.saketsuman.com/ready
# google_health_enabled becomes true only after a member has credentials + Enable saved
# OpenAPI should include:
#   POST /api/v1/integrations/google-health/connect
#   GET  /api/v1/integrations/google-health/callback
#   POST /api/v1/integrations/google-health/sync
```

CSV import remains the fallback if a metric is empty or the account is not linked. See [google-health-integration.md](google-health-integration.md).

## Scheduling

Cron uses `Asia/Kolkata`. Wrappers under `scripts/cron/` use flock locks and idempotency markers to prevent duplicate sync/report/email work. Weekly and monthly share a report lock so PDF generation does not overlap.

Google Health:
- **Dashboard → Sync now** (active member) or **Sync all members** for manual verification
- **Every 5 minutes:** `scripts/cron/sync-frequent.sh` via `infrastructure/cron/family-health.crontab`
- Install/update crontab on the VM after deploy:
  ```bash
  sudo cp /opt/family-health/infrastructure/cron/family-health.crontab /etc/cron.d/family-health
  sudo chmod 644 /etc/cron.d/family-health
  ```

## Backup / restore / rollback

| Script | Purpose |
| --- | --- |
| `scripts/backup.sh` | Encrypt reports; optional Firestore export to an approved bucket |
| `scripts/restore.sh` | Decrypt and restore reports; prints Firestore import pointer |
| `scripts/rollback.sh` | Re-tag previous images and recreate containers (**volumes preserved**) |
| `scripts/healthcheck.sh` | Container + HTTP checks |

Retention: last 14 encrypted backups by default.

## Deploy / update

```bash
./scripts/deploy.sh    # validate → build → up → health → tag release
./scripts/update.sh    # git pull --ff-only && deploy
./scripts/rollback.sh  # previous release tags
```

Deploy refuses placeholder `DOMAIN=YOURDOMAIN.com` and missing production secrets.

## Cross-border note

Patient in India; caregiver access from Canada; processing/hosting in `us-central1` (USA). See [privacy.md](privacy.md).

## Production cutover gate

Do **not** run `deploy.sh` against a real VM until:

- [ ] Billing approval recorded
- [ ] DNS owned and pointed
- [ ] `.env` secrets generated
- [ ] Firebase project on Spark confirmed
- [ ] Firestore location reviewed
- [ ] Google Health enablement decision recorded
- [ ] [production-checklist.md](production-checklist.md) completed
