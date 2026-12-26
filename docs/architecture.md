# ManVerse v3 System Architecture

This document is the canonical architectural reference for ManVerse v3. All implementation decisions must align with the Architecture Decision Records (ADRs) and boundaries defined here.

> Related documents: [`AGENTS.md`](../AGENTS.md) · [`engineering-standards.md`](engineering-standards.md) · [`scraping-standards.md`](scraping-standards.md) · [`security-standards.md`](security-standards.md) · [`desktop-packaging-standards.md`](desktop-packaging-standards.md) · [`revamp-roadmap.md`](revamp-roadmap.md)

---

## 1. High-Level Component Architecture

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Tauri["Tauri v2 Desktop App<br/>(Rust Shell + OS WebView + System Tray)"]
    Web["Browser / LAN / Self-Hosted Web Client"]
  end

  subgraph Frontend["app/ (React 18 + Vite + TanStack Query)"]
    UI["Preserved Aesthetics, Themes & Pages<br/>(Virtualized Reader, Abortable Queries)"]
    Bridge["app/lib/desktop.ts<br/>(Tauri IPC / Web Fallback)"]
  end

  subgraph Backend["api/ (Hono — Tauri Sidecar OR Standalone Node 22+ / Bun Server)"]
    Routes["Validated OpenAPI Routes<br/>(SSRF Defense, Sessions, Streaming Image Proxy)"]
    Sched["Two-Lane Fair Scheduler & Coalescer<br/>(HTTP Lane + Browser Lane + Token Buckets)"]
    Cache["Unified 2-Tier Cache<br/>(Bounded LRU RAM + SQLite scraper_cache + SWR)"]
    Static["Static SPA Serving<br/>(LAN Mode & Self-Hosted Docker)"]
  end

  subgraph CorePkgs["packages/"]
    Core["@manverse/core<br/>(Types, Pure Provider Registry, OS Paths)"]
    Scrapers["@manverse/scrapers<br/>HTTP-First SDK (fetch + cheerio + CookieJar)<br/>Asura | MangaGG | Toonily | MangaFire"]
    Browser["Lazy On-Demand BrowserPool<br/>(puppeteer-core + System Edge/Chrome Discovery)"]
    DB["@manverse/database<br/>(node:sqlite / bun:sqlite, WAL, Versioned Migrations)"]
    DL["@manverse/downloader & @manverse/pdf<br/>(node:fs/promises, Direct JPEG/PNG + WASM WebP→JPEG)"]
    Ani["@manverse/anilist<br/>(Serialized FIFO RateLimiter + Retry-After)"]
  end

  Tauri -->|"Win32 Job Object / Unix PG + Dynamic Port"| Backend
  Tauri --> UI
  Web --> UI
  UI -->|"TanStack Query + AbortSignal"| Routes
  UI --> Bridge
  Bridge --> Tauri
  Routes --> Sched
  Routes --> Cache
  Routes --> Static
  Sched --> Scrapers
  Scrapers -->|"Rare CF / VRF Only"| Browser
  Routes --> DB
  Routes --> DL
  Routes --> Ani
  Core -.-> Scrapers
  Core -.-> DB
  Core -.-> UI
```

---

## 2. Package Dependency DAG

```text
packages/core             (types, pure provider metadata, OS path helpers, safe path sanitization)
  ├── packages/database   (driver.ts, schema.ts, migrations.ts, cache.ts, sessions.ts, domain repos)
  ├── packages/anilist    (GraphQL client, serialized RateLimiter, retry-after, OAuth helper)
  ├── packages/pdf        (PDFKit direct JPEG/PNG + @jsquash WASM WebP→JPEG)
  ├── packages/downloader (node:fs/promises chapter & PDF downloader)
  └── packages/scrapers   (IProviderScraper, ProviderHttpClient, CookieJar, MadaraProvider, BrowserPool)

api/                      (pure createApp() factory + dual-runtime server.ts entrypoint)
  └── depends on: core, database, anilist, pdf, downloader, scrapers

app/                      (React 18 + Vite + Tailwind + TanStack Query + @tanstack/react-virtual)
  └── depends on: @manverse/core ONLY  (strictly forbidden: @manverse/scrapers or any server pkg)

src-tauri/                (Tauri v2 Rust shell replacing desktop/)
  └── bundles: app/dist + single-file compiled sidecar (binaries/manverse-api-<target-triple>)
```

### Hard Boundary Rules
- `@manverse/core/providers` MUST remain 100% browser-safe (zero Node builtins, zero server Zod schemas, zero Puppeteer imports).
- `api/src/index.ts` exports a pure `createApp()` factory with **zero module-load side effects** (no `console.log`, no `process.on`, no `listen`). Server lifecycle lives exclusively in `api/src/server.ts`.
- `api/src/routes/*` MUST NOT contain raw SQL queries; all persistence lives in `@manverse/database`.
- `packages/database/src/driver.ts` is the **only** file allowed to import `bun:sqlite` or `node:sqlite`.

---

## 3. Architecture Decision Records (ADRs)

### ADR-001: Tauri v2 Desktop Shell + Compiled Baseline Single-File Sidecar
- **Context**: The legacy Electron architecture shipped Chromium + Node (~200 MB) + an AVX2-only Bun binary (~100 MB, crashing with `0xC000001D` on older CPUs) + thousands of loose unbundled `node_modules` files + uncompiled TypeScript, and still required a second system Chrome binary. On Windows, NSIS extraction was slow, AV flagged loose binaries, and `SIGTERM` orphaned Chrome processes.
- **Decision**: Replace `desktop/` (Electron) with `src-tauri/` (Tauri v2 Rust shell + OS WebView + native System Tray + native updater/notifications). Compile `api/src/server.ts` into a **single-file baseline executable** via `bun build --compile --target=bun-<os>-<arch>-baseline` (no AVX2 requirement on x64, zero loose `node_modules`).
- **Supervision**: `src-tauri/src/sidecar.rs` assigns the sidecar to a **Win32 Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) on Windows and a dedicated process group on Unix, guaranteeing zero orphan processes even on hard crash.
- **Consequences**: Total desktop installer shrinks from ~250–300 MB+ to ~25–35 MB; startup is near-instant; Electron's `electron-updater` cannot auto-upgrade into Tauri, so v3.0.0 is a clean installer upgrade that preserves settings and `data.db`.

### ADR-002: Dual-Runtime API Server & Single-Port Self-Hosting
- **Context**: Users need desktop-first local usage with LAN sharing **and** clean standalone self-hosting (Node.js 22+, Bun, Docker) without maintaining two backends.
- **Decision**: Split `api/src/index.ts` (`createApp()`) from `api/src/server.ts`, which runs natively on:
  - **Bun** (including compiled Tauri sidecar): `Bun.serve({ port, hostname, fetch: app.fetch, idleTimeout: 120 })`.
  - **Node.js 22+**: `@hono/node-server` (`serve({ fetch, port, hostname })`) with `requestTimeout = 120_000`.
- **Static SPA Serving**: In LAN mode and Docker self-hosting, the Hono API serves `app/dist` directly on the same port (replacing Electron's fragile separate Node `http.createServer`).
- **Docker**: Multi-stage `node:22-slim` `Dockerfile` + `docker-compose.yml` for one-command self-hosting.

### ADR-003: Runtime-Agnostic SQLite with Inline Schema & Versioned Migrations
- **Context**: `bun:sqlite` directly blocked Node.js execution; `fs.readFileSync(new URL('./schema.sql', import.meta.url))` breaks in single-file compiled binaries; missing `busy_timeout`/`synchronous=NORMAL` caused `SQLITE_BUSY` and ~900 fsyncs per library sync; `ALTER TABLE ... RENAME` with `foreign_keys = ON` corrupted child FKs.
- **Decision**: Implement `packages/database/src/driver.ts` selecting `bun:sqlite` when `typeof Bun !== 'undefined'` and built-in `node:sqlite` (`DatabaseSync`) under Node 22+ (zero native C++ addons). Inline SQL schema in `schema.ts` as TypeScript strings. Manage schema exclusively through transactional `PRAGMA user_version` migrations (`v1` base + missing indexes, `v2` `scraper_cache` + `auth_sessions`, `v3` legacy FK repair).

### ADR-004: HTTP-First Scraper SDK + Lazy On-Demand `BrowserPool` + Streaming Image Proxy
- **Context**: Coupling `IScraper` to Puppeteer forced full Chromium tabs even for raw HTML fetches and **every single proxied image**, causing 10–35s+ latencies, 130s fallback storms on MangaFire, and Chrome crashes.
- **Decision**:
  - Rebuild `@manverse/scrapers` around `IProviderScraper` taking `ScrapeContext { http, browser, signal, timeoutMs }`.
  - Primary path is `ProviderHttpClient` (`fetch` + per-provider `CookieJar` + modern Chrome headers + manual SSRF-safe redirects) + `cheerio` HTML parsing.
  - Fallback path is a lazy, idle-expiring `BrowserPool` built on `puppeteer-core` + cross-platform system browser discovery (Windows Edge/Chrome/Brave, macOS `/Applications`, Linux system/snap/flatpak/`chrome-linux64`). Single-flight `harvestClearance()` solves Cloudflare once and feeds cookies back to `CookieJar`.
  - All image proxying streams directly over HTTP with cookies and default `Referer` — never launching a Chrome tab per image.
  - Replace native `sharp` (35 MB libvips) in `@manverse/pdf` with direct JPEG/PNG pass-through and lightweight pure-WASM `@jsquash/webp` + `@jsquash/jpeg` conversion.

### ADR-005: TanStack Query + Virtualized Reader (Aesthetics Preserved)
- **Context**: Ad-hoc `useEffect` fetches lacked `AbortController`, blasted 12–25+ uncancelled scrapes per view, polled continuously during reading, and mounted 80–200+ full-resolution webtoon `<img>` tags at once.
- **Decision**: Keep all existing visual design, themes (`Liquid Glass`, `Ocean Depths`, etc.), and layout polish intact. Replace ad-hoc server state with `@tanstack/react-query` (universal `AbortSignal`, shared dedup/cache, visibility-aware polling) and virtualize `Reader.tsx` with `@tanstack/react-virtual`. Add `<ErrorBoundary>`, `DOMPurify`, strict TypeScript (`strict: true`), and remove `@manverse/scrapers` from `app/package.json`.

### ADR-006: `pnpm` as Single Package Manager
- **Context**: Having both `pnpm-lock.yaml` and a stale `bun.lock` caused divergent dependency graphs (`@gsap/react`, `gsap`, `@radix-ui/react-dropdown-menu` missing in `bun.lock`), and root `postinstall` baked `localhost:3001` into CI builds.
- **Decision**: Delete `bun.lock`, remove root `postinstall`, standardize all workspace scripts and CI on `pnpm --frozen-lockfile`. Invoke `bun` explicitly only inside `scripts/build-sidecar.ts` (and sidecar CI step).

---

## 4. Unified OS Path Matrix

Single source of truth: `packages/core/src/paths.ts` (`resolveAppPaths()`).

| Purpose | Windows | macOS | Linux (XDG) | Env Override |
|---|---|---|---|---|
| **Data Dir** (`data.db`, `settings.json`) | `%APPDATA%\ManVerse` | `~/Library/Application Support/ManVerse` | `${XDG_DATA_HOME:-~/.local/share}/manverse` | `MANVERSE_DATA_DIR` / `MANVERSE_CONFIG_DIR` |
| **Database File** | `<dataDir>\data.db` | `<dataDir>/data.db` | `<dataDir>/data.db` | `MANVERSE_DB_PATH` |
| **Cache Dir** (temp/browser cache) | `%LOCALAPPDATA%\ManVerse\cache` | `~/Library/Caches/ManVerse` | `${XDG_CACHE_HOME:-~/.cache}/manverse` | `MANVERSE_CACHE_DIR` |
| **Log Dir** (`api.log`, `desktop.log`, scraper JSONL) | `%LOCALAPPDATA%\ManVerse\logs` | `~/Library/Logs/ManVerse` | `${XDG_STATE_HOME:-~/.local/state}/manverse/logs` | `MANVERSE_LOG_DIR` |
| **Downloads Dir** (offline PDFs/chapters) | `%LOCALAPPDATA%\ManVerse\downloads` | `<dataDir>/downloads` | `<dataDir>/downloads` | `MANVERSE_DOWNLOAD_PATH` |

### Legacy Automatic Migration
On startup, if the target `data.db` does **not** exist and the legacy path (`~/.config/manverse/data.db`) **does** exist, `@manverse/database` copies it cleanly (along with `-wal`/`-shm` if present, or checkpoints first) to the new unified location and logs the migration without deleting the original backup.

### Never Override OS Temp on Windows
`desktop` / `src-tauri` MUST NOT overwrite `TEMP`/`TMP`/`TMPDIR` on Windows to point into Roaming `%APPDATA%`. Only apply custom writable temp directories on Linux when the system temp dir is unusable.

---

## 5. Runtime Request & Data Flows

### Provider Search / Details / Chapter Flow
1. Frontend `TanStack Query` sends request with `AbortSignal` (30s timeout).
2. API validates query/URL via Zod + SSRF allowlist.
3. Unified 2-tier cache checks:
   - Tier 1: Bounded `LruCache` (RAM)
   - Tier 2: SQLite `scraper_cache` (optional SWR background refresh)
4. On miss (or `forceRefresh`), joins/starts a **ref-counted single-flight** task inside `Two-Lane Scheduler` (`HTTP` lane by default; `Browser` lane only if provider calls fallback).
5. Provider executes HTTP `fetch` + `cheerio`. On `403`/`503` Cloudflare signature, invokes single-flight `BrowserPool.harvestClearance()`, updates `CookieJar`, and retries HTTP once.
6. Validates payload (`isValidSearchResult` / `isValidDetails` / `shouldCacheChapter`) **before** writing to RAM + SQLite cache.

### Streaming Image Proxy Flow
1. Reader requests `GET /api/chapters/image?url=...&provider=...`.
2. API validates protocol (`https:`), exact/leading-dot host allowlist, and non-private IP.
3. Streams image directly via `ProviderHttpClient` (`redirect: 'manual'` hop validation, provider `CookieJar`, default `Referer`, 15s timeout, `c.req.raw.signal`).
4. On `403` CF challenge, triggers single-flight cookie refresh and retries HTTP once.
5. Validates HTTP `200` and raster `Content-Type` allowlist (rejects HTML and `image/svg+xml`).
6. Pipes `ReadableStream` directly to client with `Cache-Control` (never buffers full chapter images in RAM, never spawns a Chrome tab).
