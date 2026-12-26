# ManVerse Agent Engineering Governance (`AGENTS.md`)

This document is the binding engineering contract for every AI agent and contributor modifying ManVerse. Read it **before** reading, planning, or editing any code.

---

## 1. Mandatory Reading Order

Before modifying any subsystem, you **MUST** read the following documents in order:

1. [`AGENTS.md`](AGENTS.md) *(this file)* — non-negotiable invariants & forbidden anti-patterns.
2. [`docs/architecture.md`](docs/architecture.md) — system architecture, ADRs, package DAG, OS paths.
3. [`docs/revamp-roadmap.md`](docs/revamp-roadmap.md) — current phase status, scope boundaries, confirmed decisions.
4. **Subsystem Standard(s)** matching the files you will touch:
   - Scrapers, image proxy, downloader, PDF, AniList → [`docs/scraping-standards.md`](docs/scraping-standards.md)
   - API auth, sessions, SSRF, CORS, validation, XSS, filesystem paths → [`docs/security-standards.md`](docs/security-standards.md)
   - TypeScript, concurrency, caching, SQLite, frontend, Reader, observability, tests → [`docs/engineering-standards.md`](docs/engineering-standards.md)
   - Tauri v2 (`src-tauri/`), sidecar compilation, CI/CD, installers, Docker → [`docs/desktop-packaging-standards.md`](docs/desktop-packaging-standards.md)

---

## 2. Absolute Forbidden Anti-Patterns ("NEVER DO THESE")

Every rule below maps directly to a real production bug found in the v2.x audit. Violating any of them is an automatic PR/phase rejection.

### Scraping & Browser Automation
- **NEVER** require Puppeteer/Playwright in a scraper interface (`IScraper` / `IProviderScraper`).
- **NEVER** launch a browser tab to parse already-fetched HTML (use `cheerio`, never `page.setContent` or `DOMParser` inside `page.evaluate`).
- **NEVER** fetch chapter images through a headless browser tab (`fetchImage` via Chrome is **banned**). Images MUST stream over HTTP with the provider's cookie jar and default `Referer`. *One exception, approved by the owner:* when that HTTP request is challenged and a page solver is configured (`MANVERSE_SOLVER`), the solver fetches the image in its single tab, never a tab per image. See [`docs/solver-plugins.md`](docs/solver-plugins.md).
- **NEVER** add a private cache inside a scraper provider class. All caching MUST live in the single backend 2-tier cache (`LruCache` RAM + SQLite `scraper_cache`).
- **NEVER** write double-escaped regexes inside JS regex literals (e.g., `/\\b/`, `/\\s/`, `/\\[/`).
- **NEVER** use bare `img` in chapter image selectors (pulls logos, ads, icons, and thumbnails).
- **NEVER** write unbounded `scrollToBottom` loops or call `page.reload()` inside Cloudflare challenge waits.
- **NEVER** depend on full `puppeteer` (300 MB+ browser download); use `puppeteer-core` with cross-platform system browser discovery (Windows Edge/Chrome/Brave, macOS `/Applications`, Linux system/snap/flatpak/`chrome-linux64`).
- **NEVER** leave browser listeners (`request`/`response`), timers, or interception enabled outside `try/finally`.

### Frontend, State & Reader
- **NEVER** fire uncancelled frontend `fetch()` calls. Every API request and query MUST accept and forward `AbortSignal` with an explicit timeout.
- **NEVER** fan-out speculative background scrapes on AniList search or `Details` mount, and **NEVER** send `refresh=true` on automatic discovery searches.
- **NEVER** mount 100+ raw `<img>` webtoon pages simultaneously in `Reader.tsx` without virtualization (`@tanstack/react-virtual`).
- **NEVER** import `@manverse/scrapers` (or any Node/Bun/Puppeteer/server-only package) inside `app/`. Browser-safe provider metadata MUST come from `@manverse/core/providers`.
- **NEVER** mix competing animation engines (GSAP + Framer Motion + CSS transitions) on the same DOM element/property.
- **NEVER** poll backend health/sync endpoints continuously while `document.hidden` or during active reading.
- **NEVER** render external HTML (such as `user.about`) via `dangerouslySetInnerHTML` without `DOMPurify.sanitize()`.

### Runtime, Database & Concurrency
- **NEVER** use Bun-only shell commands (``$`mkdir -p` ``, ``$`rm -rf` ``), `Bun.write`, or `Bun.file` in shared packages. Use `node:fs/promises` so packages stay runtime-agnostic across Node.js 22+ and Bun.
- **NEVER** import `bun:sqlite` or `node:sqlite` directly outside `packages/database/src/driver.ts`.
- **NEVER** run `ALTER TABLE ... RENAME` in SQLite while `PRAGMA foreign_keys = ON` (rewrites child foreign keys to point to the renamed legacy table).
- **NEVER** open SQLite without `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`, `PRAGMA synchronous = NORMAL`, and `PRAGMA foreign_keys = ON`.
- **NEVER** write destructive SQLite upserts that overwrite unprovided columns with `NULL`/`0` or replace autoincrement `id`s via `INSERT OR REPLACE` when existing references matter.
- **NEVER** run raw SQL inside API route handlers (`api/src/routes/*`); encapsulate queries in `@manverse/database`.
- **NEVER** read synchronous disk cache before checking in-memory cache, and **NEVER** let `cache.getOrLoad()` re-insert invalid results after a loader rejects them.
- **NEVER** bind a single caller's `AbortSignal` directly to a shared coalesced in-flight promise (use ref-counted cancellation).
- **NEVER** start an HTTP server in Bun without an explicit `idleTimeout` (default 10s kills long scrapes).

### Security & Validation
- **NEVER** pass unvalidated URLs into `fetch()` or a headless browser (enforce `https:`, provider/image host allowlists, and block private/loopback/link-local IPs).
- **NEVER** check host allowlists with bare `.endsWith('domain.tld')` (allows `evildomain.tld` bypass). Match exact hostname or leading-dot `.domain.tld`.
- **NEVER** use `redirect: 'follow'` in image proxies or scraper fetches without per-hop allowlist validation (`redirect: 'manual'`).
- **NEVER** serve HTML or `image/svg+xml` from the image proxy. Enforce an explicit raster image `Content-Type` allowlist.
- **NEVER** use `z.coerce.boolean()` for query parameters (`Boolean("false") === true`).
- **NEVER** embed raw AniList OAuth tokens inside JWT payloads, redirect query strings, or `/api/auth/me` responses.
- **NEVER** sign deterministic guest JWTs without unique `guestId`, `jti`, `iat`, and `exp`.
- **NEVER** decode JWT payloads without verifying the signature (including `/api/auth/recover`).
- **NEVER** trust `X-Forwarded-Host` / `X-Forwarded-Proto` unless `TRUST_PROXY=true` with an explicit host allowlist.
- **NEVER** concatenate user input (including `provider`) into filesystem paths or `rmSync` without enum validation, `sanitizePathSegment()`, and `assertPathInsideDir()`.
- **NEVER** return raw `err.message` internals on unexpected `500` responses, and **NEVER** reflect `Origin` / `*` with `credentials: true` in CORS.

### Desktop, Build, Packaging & Repo Hygiene
- **NEVER** ship AVX2-only Bun sidecars on x64 (`bun-windows-x64`, `bun-linux-x64`). Always compile with **`-baseline`** targets (`bun-windows-x64-baseline`, `bun-linux-x64-baseline`) to prevent `0xC000001D` / `SIGILL` crashes.
- **NEVER** ship loose unbundled `node_modules` or uncompiled TypeScript inside desktop installers.
- **NEVER** write runtime logs, databases, caches, or temp files into `process.cwd()`, `Program Files`, or AppImage read-only mounts. Always use `@manverse/core/paths` / env overrides.
- **NEVER** hardcode double-escaped Windows paths (e.g., `'C:\\\\Program Files\\\\...'`); always use `path.join()` and env vars (`%ProgramFiles%`, `%LOCALAPPDATA%`).
- **NEVER** spawn `.cmd` files on Windows without `shell: true`, and **NEVER** spawn sidecar/child processes on Windows outside a Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`).
- **NEVER** commit `bun.lock` once migrated to `pnpm-lock.yaml` (`pnpm` is the single package manager).
- **NEVER** add a root `postinstall` script that creates `.env` files or bakes `localhost` into production builds.
- **NEVER** commit empty `catch {}` blocks without an explicit comment justifying why the error is intentionally ignored.

---

## 3. Architecture & Package Boundary Map

Strict unidirectional dependency DAG (no circular or upward imports):

```text
packages/core            Zero server/runtime deps (types, pure provider metadata, OS paths)
  ├── packages/database    Runtime-agnostic SQLite adapter (node:sqlite / bun:sqlite), migrations, scraper_cache, auth_sessions
  ├── packages/anilist     AniList GraphQL client, serialized FIFO RateLimiter, retry-after backoff
  ├── packages/pdf         Direct JPEG/PNG embedding + pure-WASM WebP→JPEG (NO native sharp)
  ├── packages/downloader  node:fs/promises chapter downloader (NO Bun shell commands)
  ├── packages/scrapers    HTTP-first SDK (fetch + cheerio + CookieJar + lazy puppeteer-core BrowserPool)
  │
  ├── api/                 Hono API (pure createApp() + dual-runtime server.ts for Node 22+ & Bun sidecar)
  │     depends on: core, database, anilist, pdf, downloader, scrapers
  │
  ├── app/                 React 18 + Vite + TanStack Query + @tanstack/react-virtual (preserves UI aesthetics)
  │     depends on: @manverse/core ONLY  (NEVER @manverse/scrapers, @manverse/database, api, etc.)
  │
  └── src-tauri/           Tauri v2 Rust shell (OS WebView + Job Object sidecar supervisor + System Tray)
        bundles: app/dist + single-file compiled sidecar binary (binaries/manverse-api-<triple>)
```

---

## 4. Mandatory Verification Gate

Before declaring ANY phase, PR, or delegated task complete, run and report the real output of all applicable checks:

1. **Typecheck**: `pnpm -r typecheck`
2. **Unit, Contract & Security Tests**: `pnpm -r test` (or targeted package filter + full run at phase gate)
3. **Frontend Production Build**: `pnpm --filter manverse build` (and confirm `@manverse/scrapers` / `puppeteer` are NOT in the bundle graph)
4. **Desktop / Sidecar Verification** (when touching `src-tauri/` or `scripts/build-sidecar.ts`): `cargo test` in `src-tauri/` and sidecar `/health` smoke check (or document clearly if host lacks Rust/Bun/WebKitGTK)
5. **Roadmap Sync**: Update checkboxes and verification notes in [`docs/revamp-roadmap.md`](docs/revamp-roadmap.md).

If a test fails, fix the root cause—**never** disable, skip, weaken, or mock out the assertion to make it pass.

---

## 5. Subagent & Context Discipline

When orchestrating or delegating work:

- **Scope explicitly**: Every subagent brief must name the exact files it owns, the exact forbidden files it must not touch, and the exact verification commands it must run.
- **Pass context cleanly**: Require every subagent to read `AGENTS.md` + the relevant `docs/*.md` standard before editing.
- **Use capable models**: Do not delegate complex implementation or architectural refactors to weak/undersized models; match model capability to task complexity.
- **No silent failures**: Subagents must report exact errors, skipped checks (e.g., missing local toolchain), and diffs honestly.
- **Never widen scope unasked**: If a fix requires changing another subsystem's contract or an undocumented architectural decision, stop and escalate back to the lead/planner.
- **Phase-by-phase gates**: Keep context grounded in `docs/revamp-roadmap.md` and verify each phase cleanly before beginning the next.
