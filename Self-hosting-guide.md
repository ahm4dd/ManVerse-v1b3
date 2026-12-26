# ManVerse Self-Hosting Guide

This guide explains how to run ManVerse on one machine and access it from phones, tablets, or other computers on your network — or deploy it headlessly on a home server, NAS, or VPS.

If you only use ManVerse on a single desktop/laptop, you do **not** need this guide — just install the desktop app from [docs/installation.md](docs/installation.md).

---

## Quick Glossary

- **Host machine:** The computer or server running ManVerse.
- **Client device:** Your phone, tablet, or secondary computer opening ManVerse in a browser.
- **Single-port serving:** ManVerse serves both the built React frontend (`app/dist`) and the Hono API from a single port (`3001`), eliminating separate UI servers and CORS headaches.
- **LAN:** Your local network (same Wi-Fi or hotspot).

---

## Choose Your Self-Hosting Mode

| Mode | Best For | Runtime Needed |
|---|---|---|
| **1. Desktop App LAN Access** | Easiest setup while your PC is on | Tauri v2 desktop app (no terminal setup) |
| **2. Docker Compose** | Always-on home servers, NAS, VPS | Docker + Docker Compose |
| **3. Standalone Node.js 22+** | Headless Linux/macOS/Windows without Docker | Node.js 22.18+ & pnpm 12+ |

---

## Security Warnings

- Do **not** expose port `3001` directly to the public internet without HTTPS and access controls.
- For public exposure, place ManVerse behind a reverse proxy (Caddy/Nginx/Traefik) with TLS, set `TRUST_PROXY=true` + `ALLOWED_HOSTS`, set a strong `JWT_SECRET`, and configure `MANVERSE_INTERNAL_TOKEN`.
- Never share `JWT_SECRET`, `MANVERSE_INTERNAL_TOKEN`, or AniList client secrets.

---

## Find Your Host IP Address

- **Windows (PowerShell):** `ipconfig` → copy the active IPv4 Address (e.g., `192.168.1.25`).
- **macOS:** `ipconfig getifaddr en0` (or `en1` for Ethernet).
- **Linux:** `ip -4 addr show` → check your active interface (`wlan0` / `eth0`).

---

## Optional: Use a `.local` Hostname (mDNS)

Instead of memorizing IP addresses, you can use `http://your-host.local:3001`:

- **macOS:** built-in. Check your name with `scutil --get LocalHostName`.
- **Windows:** install Bonjour ("Bonjour Print Services"), then rename your PC if desired.
- **Linux:** install and enable `avahi-daemon` + `nss-mdns`, and ensure `/etc/nsswitch.conf` includes `mdns4_minimal` on the `hosts:` line:
  ```bash
  # Debian/Ubuntu
  sudo apt install avahi-daemon && sudo systemctl enable --now avahi-daemon
  # Fedora
  sudo dnf install avahi nss-mdns && sudo systemctl enable --now avahi-daemon
  # Arch
  sudo pacman -S avahi nss-mdns && sudo systemctl enable --now avahi-daemon
  ```

Alternatively, assign a static DHCP reservation in your router.

---

## Mode 1 — Desktop App (Tauri v2) LAN Access

The Tauri desktop shell runs the compiled single-file API sidecar and can expose both the UI and API on one port:

1. Open **Settings → Self-hosting → LAN Access**.
2. Select your advertised host (LAN IP, `.local`, `host:port`, or a custom `https://` URL) and enable **LAN Access**. Settings persist across restarts.
3. Copy the displayed LAN URL and open it on your phone or tablet.
4. If you use AniList, update the redirect URL in `https://anilist.co/settings/developer` to:
   ```text
   http://<YOUR_HOST_IP>:<PORT>/api/auth/anilist/callback
   ```
   *(Or `https://your-domain.example/api/auth/anilist/callback` when using a custom HTTPS URL.)*

Only the host device can update AniList credentials or the redirect URL.

---

## Mode 2 — Docker Compose (Recommended for Servers)

Uses the repository's multi-stage `node:22-slim` [Dockerfile](Dockerfile) and [docker-compose.yml](docker-compose.yml).

1. Create a `.env` file next to `docker-compose.yml`:
   ```bash
   JWT_SECRET=replace-with-openssl-rand-hex-32
   # Optional:
   MANVERSE_PORT=3001
   MANVERSE_INTERNAL_TOKEN=replace-with-second-openssl-rand-hex-32
   ANILIST_CLIENT_ID=
   ANILIST_CLIENT_SECRET=
   ANILIST_REDIRECT_URI=http://YOUR_HOST_IP:3001/api/auth/anilist/callback
   ```
2. Start the service:
   ```bash
   docker compose up -d --build
   ```
3. Verify:
   ```bash
   curl http://YOUR_HOST_IP:3001/health
   ```
4. Open `http://YOUR_HOST_IP:3001` from any device on your network.

All persistent data (SQLite database, config, cache, logs, and downloaded PDFs) is stored in the `manverse_data` Docker volume mounted at `/data`.

---

## Mode 3 — Standalone Node.js 22+ Server

1. Install dependencies and build the frontend:
   ```bash
   pnpm install --frozen-lockfile
   pnpm build:app
   ```
   *(Leave `VITE_API_URL` unset so frontend calls use the same origin/port.)*

2. Create `api/.env` (loaded automatically on startup; existing environment variables take precedence):
   ```bash
   NODE_ENV=production
   PORT=3001
   MANVERSE_API_HOST=0.0.0.0
   MANVERSE_SERVE_UI=true
   MANVERSE_UI_DIR=./app/dist
   JWT_SECRET=replace-with-openssl-rand-hex-32
   FRONTEND_URL=http://YOUR_HOST_IP:3001
   CORS_ORIGIN=http://YOUR_HOST_IP:3001
   ANILIST_CLIENT_ID=
   ANILIST_CLIENT_SECRET=
   ANILIST_REDIRECT_URI=http://YOUR_HOST_IP:3001/api/auth/anilist/callback
   ```

3. Start the server:
   ```bash
   pnpm --filter @manverse/api start
   ```

4. Open `http://YOUR_HOST_IP:3001` from any device on your network.

*(For local frontend/API development with hot reload, run `pnpm setup && pnpm dev` instead.)*

---

## Firewall Rules

Single-port mode only needs TCP port `3001` (or your custom `PORT` / `MANVERSE_PORT`):

- **Windows:** Windows Defender Firewall → Advanced Security → Inbound Rule → Allow TCP `3001` on Private networks.
- **macOS:** System Settings → Network → Firewall → allow incoming connections for `node` or Docker.
- **Ubuntu/Debian (UFW):**
  ```bash
  sudo ufw allow 3001/tcp
  ```
- **Fedora/RHEL (firewalld):**
  ```bash
  sudo firewall-cmd --add-port=3001/tcp --permanent && sudo firewall-cmd --reload
  ```

---

## Run at Startup

### Linux (`systemd`)

```ini
[Unit]
Description=ManVerse Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/ManVerse
Environment=NODE_ENV=production
Environment=PORT=3001
Environment=MANVERSE_API_HOST=0.0.0.0
Environment=MANVERSE_SERVE_UI=true
Environment=MANVERSE_UI_DIR=/path/to/ManVerse/app/dist
EnvironmentFile=/path/to/ManVerse/api/.env
ExecStart=/usr/bin/env node /path/to/ManVerse/api/src/server.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

*(With Docker Compose, `restart: unless-stopped` is already configured.)*

### macOS (`launchd`) / Windows (Task Scheduler)

Run `node /path/to/ManVerse/api/src/server.ts` with the same environment variables (`MANVERSE_SERVE_UI=true`, `MANVERSE_UI_DIR=...`, `JWT_SECRET=...`), or use Docker Desktop auto-start with `docker compose up -d`.

---

## Storage & Backups

Override default OS directories using:
- `MANVERSE_DATA_DIR` (contains `data.db` and `downloads/`)
- `MANVERSE_DB_PATH` (explicit SQLite file path)
- `MANVERSE_DOWNLOAD_PATH` (explicit chapter PDFs directory)
- `MANVERSE_CONFIG_DIR`, `MANVERSE_CACHE_DIR`, `MANVERSE_LOG_DIR`

Back up `data.db` (along with `-wal`/`-shm` or while stopped) and `downloads/` regularly.

---

## AniList Redirect Rules

AniList accepts **one** redirect URI per OAuth app at a time. Make sure both `ANILIST_REDIRECT_URI` and your AniList developer app match the exact URL you use in the browser:

- Local-only: `http://127.0.0.1:3001/api/auth/anilist/callback`
- LAN: `http://YOUR_HOST_IP:3001/api/auth/anilist/callback`
- HTTPS domain: `https://manverse.example.com/api/auth/anilist/callback` (also set `TRUST_PROXY=true` and `ALLOWED_HOSTS=manverse.example.com`)

---

## Where to Go Next

- Quick start: [docs/self-hosting-quick-start.md](docs/self-hosting-quick-start.md)
- Production & reverse proxy: [docs/self-hosting-production.md](docs/self-hosting-production.md)
- Troubleshooting: [docs/self-hosting-troubleshooting.md](docs/self-hosting-troubleshooting.md)
- Configuration reference: [docs/configuration.md](docs/configuration.md)
- Desktop installation: [docs/installation.md](docs/installation.md)
