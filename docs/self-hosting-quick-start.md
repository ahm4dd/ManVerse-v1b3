# Self-Hosting Quick Start (LAN & Docker)

Use this guide when you want to open ManVerse on a phone, tablet, or another computer on your home network (or run it headlessly on a server).

For OS-specific firewall, mDNS (`.local`), and startup service instructions, see [Self-hosting-guide.md](../Self-hosting-guide.md).

---

## Option 1 — Desktop App (Tauri v2) LAN Access

No terminal setup or env files required:

1. Open **Settings → Self-hosting → LAN Access**.
2. Choose your advertised host (LAN IP, `.local`, `host:port`, or custom `https://` URL) and toggle **LAN Access** on (saved across restarts).
3. Copy the single **LAN URL** (the desktop sidecar serves both the UI and API on the same port).
4. In AniList developer settings (`https://anilist.co/settings/developer`), set the redirect URL to:
   ```text
   http://<YOUR_HOST_IP>:<PORT>/api/auth/anilist/callback
   ```
5. Open the LAN URL on your phone or tablet.

Only the host device can change AniList credentials or the redirect URL.

---

## Option 2 — Docker Compose (Recommended for Headless Servers)

Requires Docker and Docker Compose. Serves both UI and API on a single port (`3001`) with persistent storage mounted at `/data`.

```bash
export JWT_SECRET="$(openssl rand -hex 32)"
docker compose up -d --build
```

Open `http://<YOUR_HOST_IP>:3001` from any device on your network.

Verify health:

```bash
curl http://<YOUR_HOST_IP>:3001/health
```

Optional: pass `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, `ANILIST_REDIRECT_URI`, and `MANVERSE_INTERNAL_TOKEN` in a `.env` file alongside `docker-compose.yml`.

---

## Option 3 — Standalone Node.js 22+ Server

Requires **Node.js 22.18+** (for unflagged `.ts` execution) and **pnpm 12+**.

### Single-port production mode (recommended)

```bash
pnpm install
pnpm build:app
NODE_ENV=production \
  MANVERSE_API_HOST=0.0.0.0 \
  PORT=3001 \
  JWT_SECRET="$(openssl rand -hex 32)" \
  MANVERSE_SERVE_UI=true \
  MANVERSE_UI_DIR=./app/dist \
  pnpm --filter @manverse/api start
```

Open `http://<YOUR_HOST_IP>:3001`.

### Two-port development mode (hot reload)

1. Generate `api/.env`:
   ```bash
   pnpm install
   pnpm setup
   ```
2. Update `api/.env` for your LAN IP:
   ```bash
   PORT=3001
   MANVERSE_API_HOST=0.0.0.0
   FRONTEND_URL=http://<YOUR_HOST_IP>:3000
   CORS_ORIGIN=http://<YOUR_HOST_IP>:3000
   ANILIST_REDIRECT_URI=http://<YOUR_HOST_IP>:3001/api/auth/anilist/callback
   ```
3. Create `app/.env.local`:
   ```bash
   VITE_API_URL=http://<YOUR_HOST_IP>:3001
   VITE_ALLOWED_HOSTS=<YOUR_HOST_IP>,<YOUR_HOST_NAME>
   ```
4. Run both servers in separate terminals:
   ```bash
   pnpm dev:api
   pnpm dev:app -- --host 0.0.0.0 --port 3000
   ```
5. Open `http://<YOUR_HOST_IP>:3000` on your phone.

---

## Need more detail?

- Full guide: [Self-hosting-guide.md](../Self-hosting-guide.md)
- Production & reverse proxies: [self-hosting-production.md](self-hosting-production.md)
- Troubleshooting: [self-hosting-troubleshooting.md](self-hosting-troubleshooting.md)
- All env vars: [configuration.md](configuration.md)
