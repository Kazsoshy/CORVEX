# CORVEX live deploy walkthrough — Option A (Hostinger VPS)

**Goal:** Go from “no domain” to a working live system on one Hostinger VPS  
(Nginx + Node + PostgreSQL), with Cloudflare DNS and Let’s Encrypt SSL.

**Who this is for:** One branch pilot, low cost, always-on API (CORVEX runs scheduled jobs inside Node).

**Time estimate:** 2–4 hours the first time (waiting on DNS/SSL included).

**Do not skip:** Every step ends with a **✓ Check** so you know it worked before continuing.

Replace placeholders everywhere:

| Placeholder | Example |
|-------------|---------|
| `YOURDOMAIN.com` | `bhmarketing.com` |
| `YOUR_SERVER_IP` | `203.0.113.10` |
| `deploy` | Linux user name (recommended) |
| `STRONG_DB_PASSWORD` | long random password |
| `STRONG_AUTH_SECRET` | 32+ random characters |

---

## Checklist overview

1. Buy domain (Cloudflare Registrar)
2. Buy Hostinger VPS (KVM 1, 4 GB)
3. Cloudflare DNS → point domain to VPS
4. First SSH login + secure the server
5. Install Nginx, Node, PostgreSQL, Certbot, PM2
6. Create database + app user
7. Upload / clone CORVEX code
8. Configure `.env`
9. Migrate database
10. Build frontend
11. PM2 (API) + Nginx (SPA + `/api` proxy) + SSL
12. Backups + restore test
13. Deploy / update script + rollback
14. Go-live test per role
15. Monitoring

---

## Step 0 — Decide names (5 minutes)

Write these down before you buy anything:

| Item | Your value |
|------|------------|
| Domain | `corvexph.site` |
| App URL | `app.corvexph.com` |
| VPS region | Indonesia **or** Malaysia (Singapore only if Hostinger offers it at checkout) |
| Admin email for Let’s Encrypt | `________________` |

**Recommended URL shape for this repo:** one hostname + `/api` proxy (matches default `VITE_API_URL=/api`).

- Public site: `https://app.YOURDOMAIN.com`
- API (same host): `https://app.YOURDOMAIN.com/api/...`

You do **not** need `api.` as a separate subdomain unless you want it later.

---

## Step 1 — Buy the domain (Cloudflare Registrar)

**Why Cloudflare:** at-cost `.com` renewal, free WHOIS privacy, excellent DNS.  
(You can buy elsewhere; still put DNS on Cloudflare.)

1. Create a free account: https://dash.cloudflare.com  
2. Go to **Domain Registration** → search your name → purchase `.com`.  
3. After purchase, the domain should appear in your Cloudflare account as a zone.  
4. Note the **Cloudflare nameservers** shown (e.g. `ada.ns.cloudflare.com`).

**✓ Check**

- Domain status is **Active** (or “Pending nameserver update” if transferred).  
- You can open the domain’s **DNS** page in Cloudflare.

**If you already bought the domain at Hostinger**

1. Cloudflare → **Add a site** → enter the domain → Free plan.  
2. At Hostinger, change nameservers to the two Cloudflare nameservers.  
3. Wait until Cloudflare shows the zone as **Active** (can take minutes to 24h).

---

## Step 2 — Buy the Hostinger VPS

1. Open Hostinger VPS: https://www.hostinger.com/ph/vps-hosting (or your regional Hostinger site).  
2. Choose **KVM 1** (1 vCPU / **4 GB RAM** / 50 GB NVMe) — correct size for pilot CORVEX.  
3. At checkout / setup:
   - **OS:** Ubuntu **22.04** or **24.04** LTS  
   - **Location:** Indonesia or Malaysia (closest practical Asia options; pick Singapore only if listed)  
   - Set a **strong root password** (or use SSH key if Hostinger offers it at create time)  
4. Finish payment and wait until the VPS is **Running**.  
5. Copy the **public IPv4** → this is `YOUR_SERVER_IP`.

**✓ Check**

- Panel shows status **Running**.  
- You have `YOUR_SERVER_IP`.  
- You can ping it from your PC (optional): `ping YOUR_SERVER_IP`

**Cost note (checked Dec 2026):** KVM 1 often shows a promo monthly rate when prepaid (e.g. ~₱409/mo for 24 months), then renews higher (~₱679/mo). Confirm the cart before paying.

---

## Step 3 — Point DNS at the VPS (Cloudflare)

In Cloudflare → your domain → **DNS** → **Records**:

| Type | Name | Content | Proxy |
|------|------|---------|-------|
| `A` | `app` | `YOUR_SERVER_IP` | **DNS only** (grey cloud) for first SSL setup |
| `A` | `@` (optional) | `YOUR_SERVER_IP` | grey cloud (only if you want apex redirect later) |

Leave proxy **off (grey)** until Step 11 SSL works. You can turn **orange cloud** on later for CDN/WAF.

**✓ Check**

From your PC (PowerShell or terminal):

```bash
nslookup app.YOURDOMAIN.com
```

You should see `YOUR_SERVER_IP`. If not, wait 5–30 minutes and retry. Do not continue until this resolves.

---

## Step 4 — First SSH login and harden the server

### 4.1 Log in as root

From your PC (Windows PowerShell / macOS / Linux):

```bash
ssh root@YOUR_SERVER_IP
```

Accept the host key fingerprint when prompted. Enter the root password from Hostinger.

**✓ Check:** You see a Linux shell prompt as `root@...`.

### 4.2 Update packages

```bash
apt update && apt upgrade -y
```

**✓ Check:** Command finishes without errors.

### 4.3 Create a non-root user

```bash
adduser deploy
usermod -aG sudo deploy
```

Set a strong password for `deploy`.

Copy your SSH key (recommended) from your PC:

```bash
# On your PC (if you already have ~/.ssh/id_ed25519.pub or id_rsa.pub)
ssh-copy-id deploy@YOUR_SERVER_IP
```

Or on the server, as root:

```bash
mkdir -p /home/deploy/.ssh
nano /home/deploy/.ssh/authorized_keys
# paste your public key, save
chown -R deploy:deploy /home/deploy/.ssh
chmod 700 /home/deploy/.ssh
chmod 600 /home/deploy/.ssh/authorized_keys
```

**✓ Check:** Open a **new** terminal and:

```bash
ssh deploy@YOUR_SERVER_IP
```

You should land as `deploy` without using root.

### 4.4 Firewall (UFW)

Still as `deploy` (use `sudo`):

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

**✓ Check:** Status shows `22/tcp`, `80/tcp`, `443/tcp` ALLOW. Nothing else public (especially **not** 5432).

### 4.5 Fail2ban + disable root password login (after key works)

```bash
sudo apt install -y fail2ban
sudo systemctl enable --now fail2ban
```

Only after `ssh deploy@...` works with your key:

```bash
sudo nano /etc/ssh/sshd_config
```

Set (or confirm):

```
PermitRootLogin no
PasswordAuthentication no
PubkeyAuthentication yes
```

Then:

```bash
sudo systemctl restart ssh
# or: sudo systemctl restart sshd
```

**✓ Check:** New SSH as `deploy` still works. Root password login should fail.

---

## Step 5 — Install Nginx, Node.js, PostgreSQL, Certbot, PM2

Run as `deploy` with `sudo`.

### 5.1 Nginx + Certbot

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo systemctl enable --now nginx
```

**✓ Check:** Browser → `http://YOUR_SERVER_IP` shows the Nginx welcome page.

### 5.2 Node.js 20 LTS (CORVEX needs Node ≥ 18)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node -v
npm -v
```

**✓ Check:** `node -v` shows `v20.x.x`.

### 5.3 PM2 (keeps API up after reboot)

```bash
sudo npm install -g pm2
```

**✓ Check:** `pm2 -v` prints a version.

### 5.4 PostgreSQL

```bash
sudo apt install -y postgresql postgresql-contrib
sudo systemctl enable --now postgresql
sudo -u postgres psql -c "SELECT version();"
```

**✓ Check:** You see PostgreSQL 14+ version text. Service is active:

```bash
sudo systemctl status postgresql --no-pager
```

---

## Step 6 — Create database and least-privilege user

```bash
sudo -u postgres psql
```

In the `psql` prompt (paste your own strong password):

```sql
CREATE USER corvex WITH PASSWORD 'STRONG_DB_PASSWORD';
CREATE DATABASE corvex OWNER corvex;
GRANT ALL PRIVILEGES ON DATABASE corvex TO corvex;
\c corvex
GRANT ALL ON SCHEMA public TO corvex;
ALTER DATABASE corvex OWNER TO corvex;
\q
```

**✓ Check:**

```bash
psql -h 127.0.0.1 -U corvex -d corvex -c "SELECT current_user, current_database();"
```

Enter `STRONG_DB_PASSWORD`. Output should show `corvex` / `corvex`.

Confirm Postgres is **not** listening publicly:

```bash
sudo ss -lntp | grep 5432
```

You want `127.0.0.1:5432` or `::1`, **not** `0.0.0.0:5432`.

---

## Step 7 — Put CORVEX code on the server

### Option A — Git clone (recommended)

On the server as `deploy`:

```bash
sudo mkdir -p /var/www
sudo chown deploy:deploy /var/www
cd /var/www
git clone https://github.com/YOUR_USER/YOUR_REPO.git corvex
cd corvex
```

Use your real Git URL (GitHub/GitLab/private). For a private repo, use a deploy key or personal access token.

### Option B — Upload a zip from your PC

On your PC, zip the project (exclude `node_modules`, `.env`, `dist` if huge), upload with `scp`, then unzip under `/var/www/corvex`.

**✓ Check:**

```bash
ls /var/www/corvex/package.json /var/www/corvex/backend/server.js
```

Both files exist.

---

## Step 8 — Environment variables

```bash
cd /var/www/corvex
cp .env.example .env
nano .env
```

Use at least:

```env
DB_HOST=localhost
DB_PORT=5432
DB_NAME=corvex
DB_USER=corvex
DB_PASSWORD=STRONG_DB_PASSWORD

AUTH_SECRET=STRONG_AUTH_SECRET
PORT=5000
NODE_ENV=production

FRONTEND_URL=https://app.YOURDOMAIN.com

# Cloudflare Turnstile (login + forgot-password bot check) — set BOTH
# Dashboard: https://dash.cloudflare.com/ → Turnstile → Add widget
# Hostname: app.YOURDOMAIN.com (and localhost for testing if needed)
# Widget mode: Managed
TURNSTILE_SITE_KEY=0x4AAAA_YOUR_SITE_KEY
TURNSTILE_SECRET_KEY=0x4AAAA_YOUR_SECRET_KEY

# Optional until email is ready — fill before customer portal invites
# SMTP_HOST=smtp.gmail.com
# SMTP_PORT=587
# SMTP_SECURE=false
# SMTP_USER=you@gmail.com
# SMTP_PASS=your_gmail_app_password
# SMTP_FROM="Corvex Accounts <you@gmail.com>"
# COMPANY_NAME=Your Company
# SUPPORT_EMAIL=support@YOURDOMAIN.com
# SUPPORT_PHONE=+63 900 000 0000

# Optional — leave commented to use public OSRM demo
# OSRM_BASE_URL=https://router.project-osrm.org
```

Generate secrets on the server:

```bash
openssl rand -hex 32
# paste into AUTH_SECRET
```

Lock down the file:

```bash
chmod 600 /var/www/corvex/.env
```

**✓ Check:**

```bash
grep -E '^(DB_|AUTH_SECRET|FRONTEND_URL|NODE_ENV|PORT|TURNSTILE_)' /var/www/corvex/.env
```

- `AUTH_SECRET` is not empty and not the example text  
- `FRONTEND_URL` is `https://app.YOURDOMAIN.com` (no trailing slash)  
- `DB_PASSWORD` is your real password  
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are both set (login shows the Cloudflare check when both are present; omit both only for local/dev without bot protection)

**Never** use demo seed password `Corvex@2026` for real production users.

After saving Turnstile keys, restart the API (`pm2 restart corvex-api` or your process name). No frontend rebuild is required — the site key is served from `GET /api/auth/public-config`.

---

## Step 9 — Install dependencies and migrate schema

```bash
cd /var/www/corvex
npm ci
# if npm ci fails (no lockfile match), use: npm install
npm run migrate
```

**✓ Check:** Migration script prints success for the migration list and exits 0.

Optional **demo data only** (local/demo — skip for real BH production data):

```bash
# npm run seed:operational-demo
# npm run seed:saw-davao
```

Create your first real admin/OM user via your normal seed/admin process, or insert after migrate using your approved ops procedure — do not leave default demo passwords.

---

## Step 10 — Build the frontend

Same origin `/api` (Nginx will proxy) — **do not** set `VITE_API_URL` unless the API is on another host.

```bash
cd /var/www/corvex
npm run build
ls -la dist
```

**✓ Check:** `dist/index.html` exists. Build finishes without errors.

---

## Step 11 — Run API with PM2 + Nginx + SSL

### 11.1 Start the API

```bash
cd /var/www/corvex
pm2 start backend/server.js --name corvex-api
pm2 save
pm2 startup
# run the command PM2 prints (sudo env PATH=...)
```

**✓ Check:**

```bash
pm2 status
curl -s http://127.0.0.1:5000/api/health
```

Expect JSON with `"success": true` and a healthy message. Logs:

```bash
pm2 logs corvex-api --lines 50
```

You should see PostgreSQL connected and `CORVEX API running`.

### 11.2 Nginx site (SPA fallback + API proxy)

```bash
sudo nano /etc/nginx/sites-available/corvex
```

Paste (edit domain):

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name app.YOURDOMAIN.com;

    root /var/www/corvex/dist;
    index index.html;

    client_max_body_size 3m;

    location /api/ {
        proxy_pass http://127.0.0.1:5000/api/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Enable and test:

```bash
sudo ln -sf /etc/nginx/sites-available/corvex /etc/nginx/sites-enabled/corvex
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

**✓ Check:**

```bash
curl -s -o /dev /null -w "%{http_code}" http://app.YOURDOMAIN.com/
curl -s http://app.YOURDOMAIN.com/api/health
```

Expect HTTP 200 for `/` and healthy JSON for `/api/health`.  
(If DNS not ready, temporarily use `http://YOUR_SERVER_IP` with a Host header — prefer waiting for DNS.)

### 11.3 Let’s Encrypt SSL

```bash
sudo certbot --nginx -d app.YOURDOMAIN.com
```

Follow prompts (email, agree to terms). Certbot will adjust Nginx for HTTPS.

**✓ Check:**

```bash
curl -sI https://app.YOURDOMAIN.com | head -n 5
curl -s https://app.YOURDOMAIN.com/api/health
sudo certbot renew --dry-run
```

Browser: open `https://app.YOURDOMAIN.com` — padlock should be valid.

Optional HSTS (after HTTPS works for a day): in the Nginx `server` block for 443, add:

```nginx
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
```

Then `sudo nginx -t && sudo systemctl reload nginx`.

### 11.4 (Optional) Cloudflare orange cloud

After HTTPS works end-to-end, in Cloudflare DNS you may set the `app` record to **Proxied**.  
If you get redirect loops, set SSL/TLS mode to **Full (strict)**.

---

## Step 12 — Backups and restore test

### 12.1 Daily encrypted-ish off-server dump (minimum)

On the VPS:

```bash
mkdir -p /home/deploy/backups
nano /home/deploy/backup-corvex.sh
```

```bash
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date +%F)
OUT="/home/deploy/backups/corvex-${STAMP}.sql.gz"
export PGPASSWORD='STRONG_DB_PASSWORD'
pg_dump -h 127.0.0.1 -U corvex -d corvex | gzip > "$OUT"
# keep 14 days
find /home/deploy/backups -name 'corvex-*.sql.gz' -mtime +14 -delete
unset PGPASSWORD
echo "Wrote $OUT"
```

```bash
chmod 700 /home/deploy/backup-corvex.sh
# Prefer storing password in ~/.pgpass instead of the script for production
```

Cron (daily 02:15 Asia/Manila — adjust as needed):

```bash
crontab -e
```

```
15 2 * * * /home/deploy/backup-corvex.sh >> /home/deploy/backups/backup.log 2>&1
```

Also copy dumps **off the VPS** weekly (PC, another drive, or object storage). Hostinger weekly snapshots help but are not enough alone.

**Also back up:** `/var/www/corvex/backend/uploads` (product images / avatars) and `/var/www/corvex/.env` (secrets — store securely).

### 12.2 Restore test (do this once before go-live)

```bash
# Create a throwaway DB
sudo -u postgres psql -c "CREATE DATABASE corvex_restore_test OWNER corvex;"
export PGPASSWORD='STRONG_DB_PASSWORD'
gunzip -c /home/deploy/backups/corvex-YYYY-MM-DD.sql.gz | psql -h 127.0.0.1 -U corvex -d corvex_restore_test
psql -h 127.0.0.1 -U corvex -d corvex_restore_test -c "\dt"
sudo -u postgres psql -c "DROP DATABASE corvex_restore_test;"
```

**✓ Check:** `\dt` lists CORVEX tables. You know restores work.

---

## Step 13 — Deploy / update script and rollback

### 13.1 Update script

```bash
nano /home/deploy/deploy-corvex.sh
```

```bash
#!/usr/bin/env bash
set -euo pipefail
APP=/var/www/corvex
cd "$APP"

echo "==> Git pull"
git pull

echo "==> Dependencies"
npm ci

echo "==> Migrate"
npm run migrate

echo "==> Build frontend"
npm run build

echo "==> Restart API"
pm2 restart corvex-api

echo "==> Done"
pm2 status
curl -s http://127.0.0.1:5000/api/health
```

```bash
chmod 700 /home/deploy/deploy-corvex.sh
```

After each code change: `ssh deploy@YOUR_SERVER_IP` then `/home/deploy/deploy-corvex.sh`.

### 13.2 Rollback plan

1. Note the last good git commit: `cd /var/www/corvex && git log -1 --oneline`  
2. If a bad deploy breaks the app:

```bash
cd /var/www/corvex
git log --oneline -10
git checkout PREVIOUS_GOOD_COMMIT
npm ci
npm run build
pm2 restart corvex-api
```

3. If a **migration** broke data: restore from yesterday’s `pg_dump` (Step 12) onto a maintenance window — practice once.  
4. Prefer forward-fix migrations; avoid destructive SQL without a backup.

**✓ Check:** You can name your rollback steps out loud and have at least one backup file on disk.

---

## Step 14 — Post-deploy test checklist (per role)

Open `https://app.YOURDOMAIN.com` and test with real (or staging) accounts.

| Role | Tests | Pass? |
|------|-------|-------|
| **Login** | Wrong password locks after policy; correct login works; idle ~15 min ends session | ☐ |
| **Collector** | See today’s list / map; record collection; upload proof photo; offline queue sync when back online | ☐ |
| **Sales** | Customer / FAR / sale flow; photo or exception reason | ☐ |
| **Branch Manager** | Branch dashboard; dispatch / SAW publish; review payments / FARs | ☐ |
| **Operating Manager** | Cross-branch views; approvals / credit as applicable; user admin | ☐ |
| **Warehouse** | Stock / transfers (if used at this branch) | ☐ |
| **Customer portal** | Activation email (needs SMTP); balance / history only | ☐ |
| **API health** | `https://app.YOURDOMAIN.com/api/health` | ☐ |
| **SPA routes** | Refresh on a deep URL (e.g. collector page) still loads (Nginx `try_files`) | ☐ |
| **Jobs** | After 15+ minutes, PM2 still online; no crash loops in `pm2 logs` | ☐ |

Fix blockers before announcing go-live to the field team.

---

## Step 15 — Monitoring (minimum)

1. **Uptime:** https://uptimerobot.com (or similar) — HTTP(s) monitor on  
   `https://app.YOURDOMAIN.com/api/health` every 5 minutes.  
2. **Process:** `pm2 status` after reboot test:

```bash
sudo reboot
# wait, then SSH again
pm2 status
curl -s http://127.0.0.1:5000/api/health
```

3. **Disk:** `df -h` weekly — watch Postgres growth from proof photos.  
4. **Errors:** `pm2 logs corvex-api --lines 100` when something fails.  
5. Alert your phone/email from the uptime tool when health check fails.

**✓ Check:** Reboot test passes; uptime monitor is green.

---

## Go-live day (short runbook)

1. DNS resolves · HTTPS padlock OK · `/api/health` OK  
2. SMTP filled if customers need invites  
3. Production users created with **unique passwords** (not seed defaults)  
4. Backup script ran once successfully  
5. Role checklist completed  
6. Tell collectors/sales the URL: `https://app.YOURDOMAIN.com`  
7. Keep Hostinger panel + Cloudflare login 2FA enabled  

---

## Troubleshooting quick hits

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Browser CORS / blocked API | `FRONTEND_URL` wrong | Must be exactly `https://app.YOURDOMAIN.com` |
| Login works but API 502 | PM2 down | `pm2 status` / `pm2 restart corvex-api` |
| Deep links 404 | Nginx missing `try_files` | Fix SPA `location /` block |
| Certbot fails | DNS not pointing yet | Wait for `nslookup`; grey-cloud DNS |
| `DB_PASSWORD is not set` | `.env` missing / wrong cwd | Ensure `/var/www/corvex/.env`; restart from that directory |
| Sessions die on restart | Missing `AUTH_SECRET` | Set permanent secret; restart PM2 |
| Photos fail / 413 | Body too large | `client_max_body_size 3m;` + Express `2mb` JSON limit in code |
| Map routing weak | Public OSRM limits | Optional paid ORS / self-host later — not required day one |

---

## Security reminder (before field use)

- [ ] UFW only 22/80/443  
- [ ] SSH keys only; root login off  
- [ ] Postgres localhost only  
- [ ] Strong `AUTH_SECRET` + DB password  
- [ ] Daily dump + off-server copy + one restore test done  
- [ ] No demo passwords in production  
- [ ] HTTPS working  

Personal data (customers, IDs, payment proofs) falls under the Philippine Data Privacy Act — confirm notices, retention, and NPC obligations with a lawyer. This walkthrough is operations guidance, not legal advice.

---

## What this walkthrough intentionally skips

- Self-hosting OSRM (expensive RAM/disk; use public router or a paid API later)  
- Splitting frontend to Cloudflare Pages (Option C)  
- Object storage migration for photos (plan when DB growth from proofs becomes painful)

When you outgrow 4 GB or one branch, resize Hostinger VPS (KVM 2) or revisit Option B/C — keep the same Nginx + PM2 pattern.
