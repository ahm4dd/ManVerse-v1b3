# Self-Hosting Troubleshooting

Use this checklist when self-hosting ManVerse via Docker, standalone Node.js 22+, or desktop LAN Access.

## Server exits immediately on startup

- `JWT_SECRET` is required in all modes (both development and production) when running the standalone API server directly, and startup fails fast if unset.
- If you put `JWT_SECRET` in `api/.env`, it is loaded automatically on startup (existing shell environment variables take precedence).
- Generate a secret with `openssl rand -hex 32` and pass it via `.env` or environment variable.

## UI does not load on phone or another device

- Confirm both devices are on the same Wi-Fi or hotspot.
- Make sure `MANVERSE_API_HOST` is set to `0.0.0.0` (not `127.0.0.1`).
- In single-port mode, verify `MANVERSE_SERVE_UI=true` and `MANVERSE_UI_DIR` points to `app/dist`.
- Check the host firewall allows TCP port `3001` (and `3000` if running the Vite dev server separately).
- Verify health from the host first: `curl http://127.0.0.1:3001/health`.

## API calls fail or CORS errors appear

- In single-port mode (Docker / desktop LAN / `MANVERSE_SERVE_UI=true`), leave `VITE_API_URL` unset so API requests use the same origin.
- In two-port dev mode, confirm `VITE_API_URL` points to the API host/port and `CORS_ORIGIN` matches the UI origin exactly.
- If admin endpoints (`/api/scraper/*`, `/api/perf/*`, credential updates) return `401`/`403`, pass `X-ManVerse-Token` matching `MANVERSE_INTERNAL_TOKEN`.

## AniList login fails or redirects to wrong host

- Redirect URI mismatch is the most common cause.
- Make sure `ANILIST_REDIRECT_URI` matches your AniList developer app **and** the exact scheme, host, and port you open in your browser (`http://HOST:3001/api/auth/anilist/callback` or `https://your-domain/api/auth/anilist/callback`).
- Behind a reverse proxy, set **both** `TRUST_PROXY=true` and `ALLOWED_HOSTS=your-domain.example`. Proxy headers are ignored otherwise.
- AniList supports only one redirect URL per app at a time. Only the host device can edit AniList credentials.

## `/api/docs` returns 404

- `/api/docs` and `/api/openapi.json` are disabled by default when `NODE_ENV=production`.
- Set `ENABLE_API_DOCS=true` temporarily if you want to inspect the OpenAPI docs.

## Chapters or images fail to load

- Check API logs under `MANVERSE_LOG_DIR` (or `docker compose logs -f manverse`).
- Confirm the host has outbound HTTPS access to the provider domains.
- For Cloudflare-protected providers requiring fallback clearance, ensure Chrome, Edge, or Brave is installed on the host (or set `PUPPETEER_EXECUTABLE_PATH`). In containers without GPU, set `PUPPETEER_DISABLE_GPU=true`.

## Port already in use

- Another process is bound to `3001` (or `3000` in dev mode).
- Change `PORT` in `api/.env` (or `MANVERSE_PORT` when using `docker-compose.yml`).
- Desktop builds automatically pick an ephemeral free port if `3001` is occupied.

## mDNS hostname (`.local`) does not resolve

- Some routers block mDNS traffic.
- On Windows, install Bonjour so `.local` resolves.
- On Linux, ensure `avahi-daemon` and `nss-mdns` are installed and enabled.
- Fall back to the raw LAN IP (e.g., `192.168.1.25`) if needed.

## Still stuck?

- Full guide: [Self-hosting-guide.md](../Self-hosting-guide.md)
- Production setup: [self-hosting-production.md](self-hosting-production.md)
- Configuration reference: [configuration.md](configuration.md)
