# Self-Hosting Production Setup

Use this guide to deploy an always-on ManVerse instance on a home server, NAS, or VPS behind HTTPS.

For a quick LAN-only setup, start with [self-hosting-quick-start.md](self-hosting-quick-start.md). For desktop LAN sharing, use **Settings → Self-hosting → LAN Access** inside the Tauri desktop app.

---

## Option A — Docker Compose (Recommended)

ManVerse ships a multi-stage `node:22-slim` [Dockerfile](../Dockerfile) and [docker-compose.yml](../docker-compose.yml) that serves both UI and API on a single port (`3001`) and persists all state under `/data`.

1. Create a `.env` file next to `docker-compose.yml`:

```bash
JWT_SECRET=replace-with-openssl-rand-hex-32
MANVERSE_INTERNAL_TOKEN=replace-with-second-openssl-rand-hex-32
FRONTEND_URL=https://manverse.example.com
CORS_ORIGIN=https://manverse.example.com
ANILIST_CLIENT_ID=your_id
ANILIST_CLIENT_SECRET=your_secret
ANILIST_REDIRECT_URI=https://manverse.example.com/api/auth/anilist/callback
TRUST_PROXY=true
ALLOWED_HOSTS=manverse.example.com
```

2. Start the container:

```bash
docker compose up -d --build
```

3. Verify health:

```bash
curl http://127.0.0.1:3001/health
```

---

## Option B — Single-Port Node.js 22+ Server

Requires **Node.js 22.18+** (for unflagged `.ts` execution) and **pnpm 12+**.

1. Install and build the frontend:

```bash
pnpm install --frozen-lockfile
pnpm build:app
```

*(Leave `VITE_API_URL` unset when serving UI and API from the same origin/port.)*

2. Configure environment variables (`api/.env` or systemd `EnvironmentFile`):

```bash
NODE_ENV=production
PORT=3001
MANVERSE_API_HOST=127.0.0.1
MANVERSE_SERVE_UI=true
MANVERSE_UI_DIR=./app/dist
MANVERSE_DATA_DIR=/var/lib/manverse
JWT_SECRET=replace-with-openssl-rand-hex-32
MANVERSE_INTERNAL_TOKEN=replace-with-second-openssl-rand-hex-32
FRONTEND_URL=https://manverse.example.com
CORS_ORIGIN=https://manverse.example.com
ANILIST_CLIENT_ID=your_id
ANILIST_CLIENT_SECRET=your_secret
ANILIST_REDIRECT_URI=https://manverse.example.com/api/auth/anilist/callback
TRUST_PROXY=true
ALLOWED_HOSTS=manverse.example.com
```

3. Start the server:

```bash
pnpm --filter @manverse/api start
```

---

## Reverse Proxy (HTTPS)

Terminate TLS with **Caddy**, **Nginx**, or **Traefik** in front of port `3001`:

- Forward `Host`, `X-Forwarded-Host`, and `X-Forwarded-Proto`.
- Because ManVerse rejects untrusted forwarding headers by default, you **must** set both:
  - `TRUST_PROXY=true`
  - `ALLOWED_HOSTS=manverse.example.com` (exact comma-separated host allowlist)

Example Caddyfile:

```caddy
manverse.example.com {
  reverse_proxy 127.0.0.1:3001
}
```

---

## Security Checklist

- **`JWT_SECRET` is mandatory:** production startup fails fast if it is missing.
- **Protect admin endpoints:** set `MANVERSE_INTERNAL_TOKEN` so `/api/scraper/*`, `/api/perf/*`, and `/api/auth/anilist/credentials` require the `X-ManVerse-Token` header.
- **Keep `CORS_ORIGIN` strict:** never use `*` in production.
- **API docs gated:** `/api/docs` and `/api/openapi.json` are disabled automatically when `NODE_ENV=production` (opt in only if needed via `ENABLE_API_DOCS=true`).
- **Back up persistent storage:** back up the Docker `manverse_data` volume (or `MANVERSE_DATA_DIR` / `MANVERSE_DB_PATH` + `MANVERSE_DOWNLOAD_PATH`).
- **Optional Cloudflare fallback:** install Chromium in custom deployments (or set `PUPPETEER_EXECUTABLE_PATH`) if a provider requires headless browser clearance.

## References

- Full guide: [Self-hosting-guide.md](../Self-hosting-guide.md)
- Quick start: [self-hosting-quick-start.md](self-hosting-quick-start.md)
- Troubleshooting: [self-hosting-troubleshooting.md](self-hosting-troubleshooting.md)
- Configuration reference: [configuration.md](configuration.md)
