# Configuration Reference

This document lists the environment variables and settings read by ManVerse v3 across `app/`, `api/`, `packages/*`, `src-tauri/`, and release scripts.

---

## Frontend (`app/`)

Set these in `app/.env.local` (or at build time before `pnpm build:app`).

- `VITE_API_URL`
  - Base URL for the API when running the frontend separately from the API.
  - Leave unset for single-port serving (Docker / desktop LAN mode), where requests use the same origin.
  - Example for local dev: `http://localhost:3001`
- `VITE_ALLOWED_HOSTS`
  - Comma-separated hostnames allowed by the Vite dev server.
  - Example: `my-machine.local,192.168.1.25`

---

## API & Server (`api/`)

Set these in `api/.env` (created for local dev via `pnpm setup`) or container/process environment variables.

### Server & Networking
- `PORT`
  - HTTP listening port. Default: `3001`.
- `MANVERSE_API_HOST`
  - Bind interface/host. Default: `127.0.0.1` (set to `0.0.0.0` in Docker or desktop LAN mode).
- `NODE_ENV`
  - Set to `production` for hardened behavior (strict `JWT_SECRET` check, `/api/docs` disabled by default, sanitized 500 errors).
- `MANVERSE_SERVE_UI`
  - Set to `true` to serve the built SPA (`app/dist`) directly from the API on a single port (used by Docker and desktop LAN mode).
- `MANVERSE_UI_DIR`
  - Directory containing the built frontend (`index.html` + `assets/`). Used when `MANVERSE_SERVE_UI=true`.
- `MANVERSE_LAN_ENABLED`
  - Set to `true` when running in desktop LAN sharing mode.

### Security, Auth & Proxy
- `JWT_SECRET`
  - **Required in production.** Used to sign/verify JWTs and derive encryption keys for stored `auth_sessions`. Generate with `openssl rand -hex 32`.
- `MANVERSE_INTERNAL_TOKEN`
  - Optional shared secret protecting admin endpoints (`/api/scraper/*`, `/api/perf/*`, `/api/auth/anilist/credentials`).
  - Clients send it via the `X-ManVerse-Token` header. Automatically generated per launch by the Tauri desktop shell.
- `MANVERSE_SETTINGS_TOKEN`
  - Optional secondary token for protecting AniList credential updates (`X-Settings-Token`).
- `FRONTEND_URL`
  - Frontend base URL used for OAuth redirects and CORS fallback. Default: `http://localhost:3000`.
- `FRONTEND_AUTH_PATH`
  - Path appended to `FRONTEND_URL` after AniList OAuth completes. Default: `/`.
- `CORS_ORIGIN`
  - Comma-separated allowed CORS origins (never use `*` with credentials). Falls back to `FRONTEND_URL` when unset.
- `TRUST_PROXY`
  - Set to `true` **only** behind a trusted reverse proxy (Nginx/Caddy/Traefik) so `X-Forwarded-Host` and `X-Forwarded-Proto` are honored. Default: `false`.
- `ALLOWED_HOSTS`
  - Comma-separated host allowlist checked when `TRUST_PROXY=true`.
- `ENABLE_API_DOCS`
  - Set to `true` to expose `/api/docs` and `/api/openapi.json` when `NODE_ENV=production` (enabled automatically outside production).

---

## Storage & OS Paths (`@manverse/core/paths`)

All runtime paths are centralized and overridable. No runtime files are written into `process.cwd()` or read-only app bundles.

- `MANVERSE_DATA_DIR` — base directory for database and downloads.
- `MANVERSE_CONFIG_DIR` — directory for desktop `settings.json` and configuration.
- `MANVERSE_CACHE_DIR` — directory for caches (including browser fallback profile/cache).
- `MANVERSE_LOG_DIR` — directory for rotating API/desktop logs (JSONL).
- `MANVERSE_DB_PATH` — explicit path to SQLite `data.db` (overrides default inside `MANVERSE_DATA_DIR`).
- `MANVERSE_DOWNLOAD_PATH` — explicit path to chapter PDF downloads (overrides default inside `MANVERSE_DATA_DIR`).

Standard OS environment variables honored when overrides are unset:
- **Linux:** `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME`
- **Windows:** `APPDATA`, `LOCALAPPDATA`
- **macOS:** `~/Library/Application Support/ManVerse`, `~/Library/Caches/ManVerse`, `~/Library/Logs/ManVerse`

---

## AniList (`packages/anilist`)

- `ANILIST_CLIENT_ID` — AniList OAuth application client ID.
- `ANILIST_CLIENT_SECRET` — AniList OAuth application client secret.
- `ANILIST_REDIRECT_URI` — Must match your AniList app settings (default: `http://localhost:3001/api/auth/anilist/callback`).
- `ANILIST_RPM` — Requests-per-minute cap for the serialized FIFO rate limiter. Default: `30`.
- `ANILIST_RATE_LIMIT` — Optional alternative rate-limit count per window.
- `ANILIST_RATE_LIMIT_WINDOW_MS` — Rate-limit window in milliseconds. Default: `60000`.
- `ANILIST_REQUEST_TIMEOUT_MS` — Per-request timeout in milliseconds. Default: `15000`.

---

## Downloads (`packages/downloader`)

- `DOWNLOAD_CONCURRENCY` — Concurrent chapter download jobs. Default: `1`.
- `DOWNLOAD_IMAGE_CONCURRENCY` — Concurrent image fetches per chapter. Default: `5`.
- `DOWNLOAD_JOB_INTERVAL_MS` — Polling interval between queue checks (ms). Default: `1500`.
- `DOWNLOAD_RETRY_LIMIT` — Retry attempts per failed image/chapter. Default: `2`.
- `DOWNLOAD_SERIES_BUDGET_MB` — Per-series disk usage budget (MB). Default: `1024`.

---

## Scrapers & Lazy Browser Fallback (`packages/scrapers`)

ManVerse uses HTTP-first scraping (`fetch` + `cheerio` + cookie jar). A headless browser (`puppeteer-core`) is launched lazily **only** when a provider requires Cloudflare clearance or JS evaluation, reusing an installed Chrome, Edge, or Brave binary.

- `PUPPETEER_EXECUTABLE_PATH` — Override automatic system browser discovery with an explicit binary path.
- `PUPPETEER_CACHE_DIR` — Override browser cache/profile directory.
- `PUPPETEER_DISABLE_GPU` — Set to `true` to pass GPU-disable flags in headless/container environments.

---

## Desktop Shell (`src-tauri/`)

- `APPIMAGE` — Set automatically by AppImage runtime; used by `updater.rs` to enable self-updates only when the AppImage file is writable by the current user.

Desktop preferences are persisted atomically in `settings.json` inside `MANVERSE_CONFIG_DIR`:
- `notifierEnabled` — Enable background chapter-release checks and minimize-to-tray on close.
- `launchOnStartup` — Register/unregister OS login startup (only touched when the value changes).
- `pollBaseMinutes` — Base interval (minutes) between notifier checks.
- `pollJitterMinutes` — Random jitter (minutes) added to each poll interval.
- `jwtSecret` — Auto-generated local JWT signing secret for the bundled sidecar.
- `anilistClientId` / `anilistClientSecret` / `anilistRedirectUri` — Saved AniList OAuth settings passed to the sidecar.

---

## CI, Release & Repo Scripts

- `TAURI_SIGNING_PRIVATE_KEY` — Minisign private key used by CI to sign Tauri updater artifacts (`latest.json`).
- `TAURI_SIGNING_PUBLIC_KEY` — Matching public key injected via CI `--config` override.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — Password for the Tauri signing key (if encrypted).
- `MANVERSE_GPG_PRIVATE_KEY` — ASCII-armored GPG private key for signing APT/DNF repos.
- `MANVERSE_GPG_KEY_ID` — GPG fingerprint or key ID used by `scripts/publish-linux-repos.sh`.
- `MANVERSE_GPG_PASSPHRASE` — Optional GPG passphrase.
- `REPO_BASE_URL` — Base URL written into generated `manverse.repo` (default: `https://ahm4dd.github.io/ManVerse`).
- `ALLOW_UNSIGNED` — Set to `1` only for local dry-runs of `scripts/publish-linux-repos.sh` without a GPG key.

---

## Quick Example (`api/.env`)

```bash
PORT=3001
MANVERSE_API_HOST=127.0.0.1
FRONTEND_URL=http://localhost:3000
FRONTEND_AUTH_PATH=/
CORS_ORIGIN=http://localhost:3000
JWT_SECRET=replace-with-openssl-rand-hex-32
ANILIST_CLIENT_ID=...
ANILIST_CLIENT_SECRET=...
ANILIST_REDIRECT_URI=http://localhost:3001/api/auth/anilist/callback
ANILIST_RPM=30
```

## Page solvers (experimental)

A browser-based plug-in for pages and images that a provider refuses to give ManVerse's HTTP client.
`MANVERSE_SOLVER` (default `flaresolverr`, or `ezsolver`, `none`) and `MANVERSE_SOLVER_URL` choose it.
See [`solver-plugins.md`](solver-plugins.md).
