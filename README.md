# ManVerse

Local-first manga/manhwa reader with AniList sync and HTTP-first provider scraping. ManVerse runs on your machine, stores your library locally, and lets you read and track progress without a hosted backend.

[![Release](https://img.shields.io/github/v/release/ahm4dd/ManVerse-v1b3?sort=semver)](https://github.com/ahm4dd/ManVerse-v1b3/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

## Why ManVerse

- **Lightweight native desktop shell:** Tauri v2 + OS WebView with a compiled single-file baseline API sidecar.
- **Local-first library:** indexed SQLite database, reading history, and offline PDF downloads stored locally.
- **Fast HTTP-first scraping:** `fetch` + `cheerio` with per-provider cookie jars and lazy on-demand `puppeteer-core` browser fallback (reusing system Edge/Chrome/Brave).
- **Smooth virtualized Reader:** virtualized webtoon scrolling with per-page retries and offline PDF playback.
- **AniList sync:** OAuth login with encrypted server-side sessions and automatic progress tracking.
- **LAN & self-hosting ready:** single-port UI + API serving for desktop LAN access, standalone Node.js 22+, or Docker.
- **In-app updates:** signed `latest.json` updates on Windows, macOS, and writable AppImage builds.

## Installation

### Windows (desktop)

Recommended (Winget):

```powershell
winget install --id Ahm4dd.ManVerse
```

Alternative (Scoop):

```powershell
scoop bucket add manverse https://github.com/ahm4dd/scoop-manverse
scoop install manverse
```

Manual:
- Download `ManVerse_<version>_x64-setup.exe` (NSIS) or `ManVerse_<version>_x64_en-US.msi` from Releases.
- Run the installer and launch ManVerse.

### macOS (desktop)

- Apple Silicon: download `ManVerse_<version>_aarch64.dmg` from Releases.
- Intel: download `ManVerse_<version>_x64.dmg` from Releases.
- Drag **ManVerse** to Applications.

### Linux (desktop, recommended)

Use the one-line installer after the GitHub Pages repo is published:

```bash
curl -fsSL https://ahm4dd.github.io/ManVerse/install.sh | sudo bash
```

Manual repo setup (apt):

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://ahm4dd.github.io/ManVerse/public.key | sudo gpg --dearmor --yes -o /usr/share/keyrings/manverse.gpg

echo "deb [arch=amd64 signed-by=/usr/share/keyrings/manverse.gpg] https://ahm4dd.github.io/ManVerse/deb stable main" | \
  sudo tee /etc/apt/sources.list.d/manverse.list > /dev/null

sudo apt update
sudo apt install manverse
```

Manual repo setup (dnf):

```bash
sudo tee /etc/yum.repos.d/manverse.repo > /dev/null <<'REPO'
[manverse]
name=ManVerse
baseurl=https://ahm4dd.github.io/ManVerse/rpm
enabled=1
gpgcheck=0
repo_gpgcheck=1
gpgkey=https://ahm4dd.github.io/ManVerse/public.key
REPO

sudo dnf install manverse
```

### Arch/Manjaro (AUR)

```bash
yay -S manverse-bin
```

`manverse-bin` extracts the native Tauri binary from the official `.deb` release (no FUSE wrapper required).

### AppImage (manual)

Download `ManVerse_<version>_amd64.AppImage` from Releases, make it executable (`chmod +x`), and run it directly.

### Docker (self-hosted)

```bash
JWT_SECRET="$(openssl rand -hex 32)" docker compose up -d
```

See [docs/installation.md](docs/installation.md) for full platform details, manual `.deb`/`.rpm` installs, and WSL tips.

## Provider requirements

ManVerse runs cleanly without bundling a 300 MB Chromium binary inside the installer by reusing the browser already installed on your OS when needed:

- **AsuraScans:** pure HTTP + HTML parsing — works out of the box with no browser required.
- **MangaFire:** requires a local Chromium-based browser in background headless mode (**Microsoft Edge** on Windows 10/11, **Google Chrome**, **Chromium**, or **Brave**).
- **Toonily & MangaGG:** protected by Cloudflare Managed Challenges. Desktop builds default to `MANVERSE_SOLVER=auto`, which checks for optional local FlareSolverr (`http://127.0.0.1:8191`) first and otherwise falls back automatically to your local Edge/Chrome/Brave browser. For headless Linux/Docker servers without a desktop browser, configure FlareSolverr or Chromium (`PUPPETEER_EXECUTABLE_PATH`).

## Updates

- **Windows / macOS / writable AppImage:** checks automatically and updates in-app via signed `latest.json`.
- **apt / dnf / AUR:** reports `managed` status in Settings and updates through your system package manager.

If the in-app updater does not find updates, verify the GitHub Release includes `latest.json`.

## AniList setup

Create your own AniList OAuth app:

1. Open `https://anilist.co/settings/developer`
2. Create a new client
3. Set the Redirect URL:

```text
http://localhost:3001/api/auth/anilist/callback
```

4. Paste Client ID and Client Secret in **Settings → AniList setup** (or in `api/.env` for self-hosting).

If you enable LAN hosting, update the redirect URL to:

```text
http://<your-lan-host>:3001/api/auth/anilist/callback
```

Only one redirect URL can be active on an AniList app at a time.

## Documentation

- [Desktop installation](docs/installation.md)
- [Configuration reference](docs/configuration.md)
- [Self-hosting quick start (LAN & Docker)](docs/self-hosting-quick-start.md)
- [Self-hosting production setup](docs/self-hosting-production.md)
- [Self-hosting troubleshooting](docs/self-hosting-troubleshooting.md)
- [Full self-hosting guide](Self-hosting-guide.md)
- [Distribution & release pipeline (maintainers)](docs/distribution.md)
- [Architecture overview](docs/architecture.md)
- [Revamp roadmap](docs/revamp-roadmap.md)

## How it works

- **Frontend (`app/`):** React 18 + Vite + TanStack Query + `@tanstack/react-virtual` (strict TypeScript, browser-safe imports only).
- **API (`api/`):** Hono server running on Node.js 22+ (`@hono/node-server`) or compiled into a single-file Bun baseline sidecar for desktop builds.
- **Shared packages (`packages/*`):**
  - `core` — shared types, OS path resolution, and browser-safe provider metadata
  - `database` — runtime-agnostic SQLite (`node:sqlite` / `bun:sqlite`), versioned migrations, `scraper_cache`, and encrypted `auth_sessions`
  - `scrapers` — HTTP-first SDK (`fetch` + `cheerio` + cookie jar) with lazy `puppeteer-core` `BrowserPool` fallback
  - `downloader` & `pdf` — `node:fs/promises` downloader with direct JPEG/PNG + pure-WASM WebP→JPEG PDF generation
  - `anilist` — AniList GraphQL client with serialized FIFO rate limiter
- **Desktop app (`src-tauri/`):** Tauri v2 Rust shell managing sidecar lifecycle (Win32 Job Object / Unix process group), System Tray, LAN sharing, notifications, and updates.

No hosted backend required.

## Development

Prerequisites:
- **Node.js 22.5+** and **pnpm 12+** (required for API, frontend, tests, and Docker)
- **End users** installing packaged releases (`.deb`, `.rpm`, `.exe`, `.msi`, `.dmg`) do **not** need Rust, Bun, or `-dev` packages — installers declare/bundle runtime libraries automatically.
- **Contributors compiling the Tauri desktop app locally:** run `pnpm setup:desktop` once (or `pnpm setup:desktop -- --check` to inspect what's missing).

```bash
pnpm install
pnpm setup          # creates api/.env with a random JWT_SECRET (never runs in CI)
pnpm dev            # starts API (:3001) and frontend (:3000) concurrently
```

Separate terminals:

```bash
pnpm dev:api
pnpm dev:app
```

Typecheck, test, and build:

```bash
pnpm typecheck
pnpm test
pnpm build:app
```

Desktop development & compilation:

```bash
pnpm setup:desktop             # installs OS build deps + Rust + Bun (if missing)
pnpm setup:desktop -- --check  # read-only dependency check
pnpm dev:desktop               # launches Tauri v2 dev shell
pnpm build:sidecar             # compiles baseline sidecar binary + runs /health smoke check
pnpm build:desktop             # compiles sidecar + builds native Tauri bundles
```

Single-port standalone server (Node.js 22+):

```bash
pnpm build:app
NODE_ENV=production \
  JWT_SECRET="$(openssl rand -hex 32)" \
  MANVERSE_SERVE_UI=true \
  MANVERSE_UI_DIR=./app/dist \
  pnpm --filter @manverse/api start
```

## Data storage

Paths are resolved centrally by `@manverse/core/paths` (and can be overridden with `MANVERSE_DATA_DIR`, `MANVERSE_CONFIG_DIR`, `MANVERSE_CACHE_DIR`, `MANVERSE_LOG_DIR`, `MANVERSE_DB_PATH`, and `MANVERSE_DOWNLOAD_PATH`):

- **Linux (XDG):**
  - Database & downloads: `~/.local/share/manverse/data.db` and `~/.local/share/manverse/downloads/`
  - Config: `~/.config/manverse/`
  - Cache: `~/.cache/manverse/`
  - Logs: `~/.local/state/manverse/logs/`
- **Windows:** `%APPDATA%\ManVerse\` (config/data/downloads) and `%LOCALAPPDATA%\ManVerse\` (cache/logs)
- **macOS:** `~/Library/Application Support/ManVerse/` (data/config/downloads) and `~/Library/Caches/ManVerse/` (cache)

An automatic one-time migration copies legacy `~/.config/manverse/data.db` databases on first startup.

## Troubleshooting

- **Missing `JWT_SECRET` in production:** run `pnpm setup` for local dev, or generate a secret with `openssl rand -hex 32`.
- **AniList login fails:** verify Client ID/Secret and make sure the Redirect URL matches the exact host, scheme, and port you opened in your browser (including single-port LAN URLs).
- **Port already in use:** change `PORT` in `api/.env` (desktop builds automatically fall back to a free local port).
- **CORS errors:** set `CORS_ORIGIN` to match your frontend origin when running UI and API on separate ports.
- **API docs return 404 in production:** `/api/docs` is disabled when `NODE_ENV=production`; set `ENABLE_API_DOCS=true` to opt in.
- **Provider issues:** try another provider or re-map the series; if Cloudflare blocks HTTP requests, ensure Chrome/Edge/Brave is installed (or set `PUPPETEER_EXECUTABLE_PATH`).

## License

Apache-2.0. See [LICENSE](LICENSE).
