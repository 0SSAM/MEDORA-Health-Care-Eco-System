# MEDORA on Oracle Cloud Always Free (Ampere A1 ARM64)

MEDORA is an Express + MySQL/MariaDB application. The supported public
deployment is Docker Compose on a Linux VM:

- **Caddy** reverse proxy with automatic Let's Encrypt TLS (ports 80/443)
- **Node app** serving the React frontend and API same-origin (localhost only)
- **MariaDB** with a persistent volume (never exposed publicly)
- Nightly encrypted backups via `scripts/backup-medora.sh`

All images are multi-arch and run on ARM64 (`node:22-alpine`,
`mariadb:10.11`, `caddy:2-alpine`).

> Static-preview routes in this repo (Cloudflare `wrangler.jsonc` /
> `preview-worker.ts`, `deploy/website-static`, Wasmer `app.yaml`) do **not**
> run the Express + MySQL backend and are not a substitute for this stack.

## 1. Oracle account (you must do this yourself)

1. Sign up at <https://www.oracle.com/cloud/free/>. A payment card and mobile
   number verification are required even for Always Free; keep the account
   on Always Free resources only to avoid charges.
2. **Home region is permanent** — choose carefully. There is no Egypt region.
   Closest to Egypt: Jeddah, Riyadh, Dubai, Abu Dhabi, Casablanca,
   Jerusalem. Ampere A1 capacity is often scarce in popular regions; if A1
   creation repeatedly fails with "out of capacity", a larger region such as
   Frankfurt usually has better availability at slightly higher latency.
   You cannot change home region later, and Always Free resources only exist
   in the home region.

## 2. Create the Always Free instance

1. Compute → Instances → Create instance.
2. Image: **Ubuntu** (latest LTS, aarch64). Shape: **VM.Standard.A1.Flex**
   within Always Free limits (total 2 OCPU / 12 GB RAM across A1 instances;
   use e.g. 2 OCPU + 12 GB for MEDORA).
3. Add your SSH public key (generate one locally with `ssh-keygen -t ed25519`
   and keep the private key safe). Note the public IP.
4. Networking → the instance subnet's security list: add ingress rules for
   TCP **80** and **443** from `0.0.0.0/0`. Restrict SSH (22) to your own IP
   if possible. Do **not** open 3000 or 3306.

Idle Always Free instances can be reclaimed by Oracle; a running MEDORA
stack with regular use and backups stored off-VM protects your data.

## 3. Domain and DNS

Trusted TLS needs a domain name. Point an A record (e.g.
`medora.example.com`) at the instance public IP. Without a domain you can
only use plain HTTP on the IP address, which browsers/Android treat as
insecure — free subdomains/DDNS can work for testing but may be rate-limited
by Let's Encrypt and are not recommended for real healthcare data.

## 4. Deploy

```bash
ssh ubuntu@<public-ip>
git clone https://github.com/0SSAM/MEDORA-Health-Care-Eco-System.git medora
cd medora
MEDORA_DOMAIN=medora.example.com ./scripts/deploy-oracle.sh
```

The script installs Docker, opens the host firewall (SSH/80/443 only),
generates `.env` with random secrets on first run, and starts the stack.
First boot applies migrations and seeds the admin account, RBAC roles, and
the drug catalog; allow a few minutes, then check:

```bash
curl https://medora.example.com/healthz
sudo docker compose --profile tls ps
sudo docker compose --profile tls logs -f app
```

Log in with the generated `MEDORA_ADMIN_PASSWORD` from `.env`, then change
it. To create the per-role staff accounts, copy your accounts JSON to the
server (never commit it), set `MEDORA_ROLE_ACCOUNTS_FILE` in `.env` to its
path inside the app container (mount it via a Compose override), or run:

```bash
sudo docker compose exec -e MEDORA_ROLE_ACCOUNTS_FILE=/run/secrets/accounts.json app \
  node scripts/provision-role-accounts.mjs --file /run/secrets/accounts.json
```

## 5. Backups

```bash
# crontab -e  (nightly 02:15, encrypted, last 14 kept)
15 2 * * * cd /home/ubuntu/medora && set -a && . ./.env && ./scripts/backup-medora.sh
```

Set `BACKUP_REMOTE` (rclone remote) to copy encrypted backups off the VM.

## 6. Connect the clients

- **Android APK / desktop:** set the server address on the login screen to
  `https://medora.example.com`, or bake it in at build time with
  `VITE_MEDORA_SERVER_URL=https://medora.example.com`.
- **Desktop remote mode:** set `MEDORA_SERVER_URL=https://medora.example.com`
  or put `{"serverUrl":"https://medora.example.com"}` in `server.json` in
  the app's user-data directory.

## Better Stack monitoring (optional)

Better Stack (betterstack.com) is monitoring/observability — uptime checks,
alerts, logs, status page. It does **not** host Medora; the Oracle VM above
does. Better Stack watches it from outside, which is exactly what you want if
Oracle reclaims an idle Always Free instance or the app crashes.

You need your own Better Stack account to activate this (free tier exists;
check current limits for monitors/check interval/log retention on their
pricing page, as they change). No token is committed to this repo.

### 1. Uptime monitor (recommended, zero code)

In Better Stack → Uptime → Create monitor:

- URL: `https://<your-domain>/healthz` (returns only `{"status":"ok"}`,
  no tenant/database/secret data), or `/api/health` for version/uptime.
- Expected status: `200`; keyword check: `"ok"`.
- Check interval: 1 minute if your plan allows, otherwise the smallest
  available (free plans are typically coarser).
- Alerts: add your email/phone/Slack/Telegram contact and an escalation
  policy so a down alert is not missed.
- Optionally publish the monitor on a Better Stack status page.

### 2. Heartbeat (built in, env-gated)

Create a Heartbeat monitor in Better Stack, copy its ping URL, and set it in
the server `.env` (never in Git — the URL contains a secret token):

```dotenv
BETTERSTACK_HEARTBEAT_URL=https://uptime.betterstack.com/api/v1/heartbeat/<token>
BETTERSTACK_HEARTBEAT_INTERVAL_MS=60000
```

Restart the app container. It pings every interval; if pings stop for longer
than the heartbeat's grace period, Better Stack alerts. Unset = disabled, and
a failed ping never breaks the app.

### 3. Logs (optional)

The app logs to stdout (`docker compose logs`). To ship them to Better Stack
Logs, run Vector or the Logtail collector on the VM pointed at the Docker
logs, using a source token from Better Stack → Logs → Sources, stored only in
the server `.env` as `BETTERSTACK_SOURCE_TOKEN`. The app itself does not read
that token, so logs keep working locally with or without Better Stack.
