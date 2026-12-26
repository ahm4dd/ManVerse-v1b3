# ManVerse Engineering Standards

These standards govern code quality, concurrency, caching, database access, frontend/Reader engineering, observability, and testing across the entire monorepo.

> Related documents: [`AGENTS.md`](../AGENTS.md) · [`architecture.md`](architecture.md) · [`scraping-standards.md`](scraping-standards.md) · [`security-standards.md`](security-standards.md)

---

## 1. TypeScript & Code Quality

- **`strict: true` everywhere**: Every workspace package (`core`, `database`, `anilist`, `pdf`, `downloader`, `scrapers`, `api`, `app`) MUST enable `strict: true` in `tsconfig.json`.
- **Zero `any`**: Use `unknown` + narrowing or Zod validation at boundaries.
- **Browser tsconfig hygiene**: `app/tsconfig.json` MUST NOT include `"types": ["node"]`. Never use Node globals (`Buffer`, `process`, `fs`) in browser code.
- **No silent error swallowing**: Empty `catch {}` blocks are forbidden unless accompanied by a brief comment stating *why* ignoring the error is safe and intentional. Unexpected errors must be logged with structured context or surfaced cleanly.
- **Pure module imports**: Exporting apps, services, or helpers MUST NOT execute I/O, start servers, log banners, or attach `process.on` listeners at import time.
- **File size discipline**: Keep modules focused and cohesive. When editing legacy monoliths (`Details.tsx`, `Settings.tsx`, `Home.tsx`, `Reader.tsx`), extract cohesive hooks/helpers rather than growing them further. Target <500 lines for new modules.
- **Runtime-agnostic packages**: Shared packages (`packages/*`) MUST work identically under both **Node.js 22+** and **Bun**. Use `node:fs/promises`, `node:path`, `node:crypto`, and standard `fetch`/`AbortSignal` — never Bun-only APIs (`Bun.write`, `Bun.file`, `$` shell commands).

---

## 2. Concurrency, Scheduling & Cancellation

### 2.1 Two-Lane Fair Scheduler (`api/src/services/scraper-queue.ts`)
- **Separate lanes** prevent slow browser tasks from blocking fast HTTP requests:
  - **HTTP lane**: default global limit `12`, per-provider limit `4–6` (tuned per provider).
  - **Browser lane**: default global limit `2`, per-provider limit `1`.
- **Per-provider token-bucket rate limiter** prevents burst hammering that triggers 429s/Cloudflare bans.
- **Round-robin fairness**: Iterate providers starting from a rotating cursor so early providers cannot monopolize global slots.
- **Backpressure & bounded wait**:
  - Enforce `maxQueueDepth` (default `64`); reject overflow immediately with HTTP `503 Service Unavailable` + `Retry-After`.
  - Enforce `queueWaitTimeoutMs` (default `30_000ms`); abort expired queued tasks before execution.
  - Disabling queue throttling MUST still respect a hard safety cap (never unleash unbounded concurrent Chromium tabs).
- **Abort-safe `drain()`**: When dequeuing an already-aborted task, reject it **and set `progressed = true`** (or continue the loop cleanly) so healthy queued tasks behind it never stall.

### 2.2 Ref-Counted Single-Flight Coalescing
- Multiple concurrent callers for the same cache key share one upstream execution via an internal `AbortController`.
- Each caller registers a lightweight abort subscription that decrements the active caller count.
- The internal `AbortController` is aborted **only when all attached callers have aborted**. Caller A navigating away MUST NEVER kill Caller B's shared scrape.

### 2.3 Universal `AbortSignal` & Timeouts
- Every outbound `fetch()`, scraper method, download, and frontend API wrapper MUST accept `signal?: AbortSignal` and enforce a finite timeout (`AbortSignal.timeout` combined via `AbortSignal.any` when supported).
- All timers (`setTimeout`, `setInterval`) MUST be cleared on completion, abort, or unmount (`try/finally` or effect cleanup).
- Background jobs (`DownloadService`, `NotifierService`, `SyncService`):
  - **Deduplicate** active/queued identical jobs (never race two PDF downloads on the same file).
  - **Lock** per-user syncs and global notifier runs with minimum cooldown (`>= 5 min`).
  - **Abort cleanly** on cancel and delete partial output files.
  - **Evict** completed job history with a bounded cap so Maps never grow forever.

---

## 3. Caching Standards

### 3.1 Single Unified 2-Tier Cache
- **Tier 1 (RAM)**: Bounded `LruCache` (`maxEntries`, default `1000`) with periodic expiry sweep and optional stale-while-revalidate (SWR).
- **Tier 2 (Persistent)**: SQLite `scraper_cache` table in `@manverse/database` (replaces flat-file JSON `ScraperCache`).
- **Zero private caches** inside scraper provider classes or route handlers.

### 3.2 Correctness Invariants
- **Read order**: Always check Tier 1 (RAM) → Tier 2 (SQLite) → live upstream load. Never perform disk/DB I/O before checking RAM.
- **Validate before caching**: `getOrLoad(key, ttlMs, loader, { forceRefresh, validate })` MUST run `validate(result)` **before** inserting into either cache tier. Invalid/empty scrapes (`results: []`, `chapters: []`, single bogus image) MUST NOT be cached.
- **Clean `forceRefresh`**: When `forceRefresh: true`, bypass both Tier 1 and Tier 2 reads and overwrite only if the refreshed result passes `validate`.
- **Safe `clear()` / `delete()`**: Track a generation counter per key/cache so an in-flight loader that started *before* `clear()` does not re-populate cleared entries when it settles.
- **Write invalidation**: Any mutation (e.g., AniList `updateProgress`/`updateStatus`/`addToList`/`removeFromList`) MUST invalidate affected cached keys (`library`, `stats`, `activity`).
- **Never cache raw OAuth tokens in keys**: Key user-scoped caches and client pools by `userId` (never by raw `accessToken`).

---

## 4. Database Standards (`@manverse/database`)

- **Required PRAGMAs on every connection**:
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA temp_store = MEMORY;
  ```
- **Schema embedding**: Store SQL schemas as TypeScript string constants (no runtime `readFileSync` of `.sql` files that break in compiled sidecars).
- **Versioned migrations only**: Use `PRAGMA user_version` with ordered, transactional migrations. Never swallow schema errors with `catch { console.warn }`.
- **Table rebuild rule**: When renaming or rebuilding a table referenced by foreign keys, run `PRAGMA foreign_keys = OFF` before the transaction, execute the rebuild + data copy, run `PRAGMA foreign_key_check` to confirm zero violations, commit, then restore `PRAGMA foreign_keys = ON`.
- **Non-destructive single-statement upserts**: Use `INSERT ... ON CONFLICT(...) DO UPDATE SET ... RETURNING *` with `COALESCE(excluded.col, col)` for optional fields. Never use `INSERT OR REPLACE` on tables whose autoincrement `id` is referenced externally.
- **Cached prepared statements**: Reuse prepared statements (`db.query`) instead of calling `db.prepare` inside hot loops.
- **Batch transactions**: Wrap bulk imports (e.g., `storeCollection`) in a single `runInTransaction()` call (1 commit instead of `3 * N` fsyncs).
- **Required indexes**: Every FK column and every `WHERE`/`ORDER BY` query path (especially `(user_id, status, updated_at DESC)`, `(user_id, needs_sync, updated_at DESC)`, `manga_mappings(provider_manga_id)`, `manga_mappings(anilist_id)`, `downloaded_chapters(downloaded_at DESC)`) must be indexed.
- **Clean `resetDatabase()`**: Close connection first and delete `dbPath`, `${dbPath}-wal`, and `${dbPath}-shm`.
- **No raw SQL in routes**: All queries go through exported repository helpers in `@manverse/database`.

---

## 5. Frontend & Reader Standards (`app/`)

### 5.1 Preserve Visual Aesthetics
- Existing themes, glassmorphism, typography, color palettes, spacing, and visual polish are approved. Engineering refactors MUST preserve aesthetics while fixing background performance, reliability, and bugs.

### 5.2 Data Fetching & State
- Use **`@tanstack/react-query`** for all server state (`staleTime`, `gcTime`, skip retry on 4xx, pass `queryFn`'s `signal` straight to `apiRequest`).
- Deduplicate boot fetches; wait for runtime API URL discovery (Tauri IPC / `getApiConfig()`) before firing authenticated boot calls.
- Polling MUST pause when `document.hidden` is true, and health/scraper polling MUST NOT run continuously during active reading (`Reader.tsx`).
- Never call `setState` inside another `setState` updater function.
- Never serialize large caches synchronously to `sessionStorage` on every keystroke/streaming chunk; debounce writes and never store full `chapters[]` arrays inside `window.history.pushState`.
- Wrap `<App />` and lazy `<Suspense>` routes with `<ErrorBoundary>` offering retry/reload UI.
- Never swallow API errors into empty arrays that look like "no results found" — show an explicit error state with a Retry button.

### 5.3 Animation Hygiene
- Use **one animation engine per DOM element/property**. Do not attach `data-gsap-reveal` to a Framer Motion `<motion.div>` animating `opacity`/`y`, and do not combine CSS `transition-transform` with GSAP/Framer `scale` on the same element.

### 5.4 Virtualized Reader (`Reader.tsx`)
- Virtualize long webtoon strips with `@tanstack/react-virtual` (only ~6–10 pages mounted in/near viewport) using dynamic `measureElement` (no rigid `min-h-[500px]` causing CLS and broken scroll-restore).
- First 3 visible pages load eagerly with `fetchPriority="high"` and `decoding="async"`; background prefetcher warms the next 3 images.
- Every page MUST have a loading skeleton and an `onError` individual **Retry page** control.
- Serve locally downloaded offline chapters directly in Reader when available.
- Next-chapter "Smart Prefetch" MUST prefetch chapter metadata + first 3 images via `queryClient.prefetchQuery` — NEVER silently enqueue PDF download jobs.
- Flush pending AniList progress sync synchronously **before** switching chapters, and clear all timers/refs on unmount.

---

## 6. Observability & Logging

- **O(1) circular ring buffers** for in-memory telemetry (`perf-monitor.ts` and `scraper-logger.ts`). Never call `Array.prototype.shift()` on hot paths.
- Use monotonic `performance.now()` for durations (never `Date.now()`).
- Compute p50/p95/p99 from **one** sorted copy per bucket.
- Do not self-record `/api/perf/*` requests in HTTP perf middleware.
- Strip internal accumulator fields (`durationSum`, `actionMap`) from public JSON responses.
- Write file logs asynchronously/buffered to `paths.logDir` (never `process.cwd()`). Make log rotation Windows-safe (handle `EPERM`/`EBUSY` gracefully without crashing or dropping active logs).
- Redact secrets consistently across both plain text and JSON (`Bearer`, `token`, `authorization`, `client_secret`, `client_id`, `x-settings-token`, `x-manverse-token`, URL query strings).

---

## 7. Testing Requirements

Every phase/PR must ship deterministic automated tests matching its surface:

| Subsystem | Required Test Types |
|---|---|
| `packages/database` | `node:sqlite` driver tests, WAL/`busy_timeout` check, migration v1→v2→v3 + FK repair test, non-destructive upsert test, `scraper_cache` expiry/scope test |
| `packages/scrapers` | HTML fixture parser tests (search, details, chapters) per provider verifying decimal chapters, scoped images (no logos/ads), URL normalization, title sanitization, zero browser launches on HTTP fixtures |
| `packages/downloader` / `pdf` | `PDFDownloader` with `.pdf` output path (`EISDIR` regression), retry/abort/cleanup test, JPEG pass-through + WebP→JPEG PDF validity & size check |
| `packages/anilist` | Serialized `RateLimiter` concurrency test, `retryWithBackoff` 4xx skip + `retryAfter` test, Zod v4 nullable schema tests |
| `api` | Queue abort-drain deadlock test, ref-counted coalescing abort isolation test, `refresh=true`/`false` test, invalid-result non-caching test, full SSRF/path-traversal/OAuth/JWT/CORS security test suite |
| `app` | Vitest tests (`Details` mapping flow, `Home` provider filter switch, virtualized `Reader`, `ErrorBoundary`, `DOMPurify`), strict `tsc`, `vite build` (bundle check excluding `@manverse/scrapers`), Playwright smoke E2E |
| `src-tauri` | `cargo test` for settings/LAN/port selection/restart backoff, sidecar `/health` smoke check |
