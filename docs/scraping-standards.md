# ManVerse Scraping, Image Proxy & Download Standards

This document defines the architecture, interfaces, fallback rules, and provider quality checklist for `@manverse/scrapers`, the API image proxy, `@manverse/downloader`, and `@manverse/pdf`.

> Related documents: [`AGENTS.md`](../AGENTS.md) · [`architecture.md`](architecture.md) · [`engineering-standards.md`](engineering-standards.md) · [`security-standards.md`](security-standards.md)

---

## 1. Core Interface: HTTP-First & Browser-Optional

`IScraper` coupled to Puppeteer `Page` is **retired**. Every provider implements `IProviderScraper` (`packages/scrapers/src/types.ts`):

```ts
export interface ScrapeContext {
  http: ProviderHttpClient;
  browser: BrowserPool;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface IProviderScraper {
  readonly provider: ProviderId;
  readonly baseUrl: string;
  readonly defaultReferer: string;
  search(ctx: ScrapeContext, term: string, page?: number): Promise<SearchResult>;
  getSeriesDetails(ctx: ScrapeContext, url: string): Promise<Manhwa>;
  getChapterPages(ctx: ScrapeContext, url: string): Promise<ManhwaChapter>;
}
```

### Rules
- No legacy `consumet: boolean` parameter.
- No private caches inside provider classes (`ScraperCache` per provider is banned).
- Every method MUST pass `ctx.signal` and `ctx.timeoutMs` into all HTTP/browser calls.
- Throw structured `ScraperError` instances with explicit codes:
  - `CLOUDFLARE_CHALLENGE` (retryable via single-flight browser clearance)
  - `RATE_LIMITED` (carries optional `retryAfterMs`)
  - `UPSTREAM_TIMEOUT`
  - `UPSTREAM_ERROR` (5xx / network)
  - `NOT_FOUND` (404)
  - `PARSE_ERROR` (selector/HTML shape changed)
  - `INVALID_URL` (failed SSRF/host validation)

---

## 2. HTTP-First Golden Path (`ProviderHttpClient` + `CookieJar`)

### 2.1 `ProviderHttpClient` (`packages/scrapers/src/http/client.ts`)
- Maintains a per-provider `CookieJar` (`packages/scrapers/src/http/cookie-jar.ts`) storing cookies by origin/domain/path/expiry (including browser-harvested `cf_clearance` cookies).
- Sends realistic, consistent modern Chrome headers (`User-Agent`, `Sec-CH-UA`, `Sec-CH-UA-Platform`, `Accept`, `Accept-Language`, `Referer`). Avoid stale UA mismatches (e.g., never hardcode `Chrome/120` when running Chrome 134+).
- Uses `redirect: 'manual'` and validates every `Location` hop against SSRF rules (see [`security-standards.md`](security-standards.md)).
- Detects Cloudflare/bot challenge responses reliably (`status === 403 || status === 503` paired with `cf-mitigated: challenge` header or known challenge HTML markers).
- Applies strict per-request timeouts (`AbortSignal.timeout`) combined with caller `signal`.

### 2.2 HTML Parsing (`cheerio`)
- Parse all fetched HTML in JavaScript with `cheerio`.
- Never send HTML strings to Puppeteer just to run `DOMParser` or `page.setContent`.
- Share parsing helpers in `packages/scrapers/src/utils/html.ts`:
  - `normalizeUrl(raw, baseUrl)`: handles `https://`, `http://`, protocol-relative `//cdn...`, root-relative `/path` (no double slashes!), relative paths, and rejects `data:`/`blob:`/`javascript:`.
  - `pickBestSrcset(srcset)`: always selects the **highest-resolution** candidate (consistent across search, details, and chapter pages).
  - `parseChapterNumber(text)`: parses decimals (`12.5`), handles case-insensitive `Chapter`/`Chap`/`Ch.`, and avoids concatenating unrelated digits (e.g., `"Season 2 Chapter 15"` → `"15"`, NEVER `"215"`).
  - `sanitizeTitle(raw)`: clean regex literals (no double-escaped `\\b`/`\\s`).

### 2.3 Shared `MadaraProvider` Base Class
- WordPress Madara sites (`MangaGG`, `Toonily`, and any future Madara site) MUST extend `packages/scrapers/src/providers/madara.ts`:
  - Pure HTTP search (`?s=...&post_type=wp-manga` + pagination).
  - Details extraction with fallback to **bounded, timed** `POST /ajax/chapters/` (and legacy `wp-admin/admin-ajax.php` `manga_get_chapters` when needed; cap page count sensibly, never 50 un-timed serial calls).
  - Chapter image extraction strictly scoped to chapter containers (`.reading-content img`, `.wp-manga-chapter-img`), reading `data-src`, `data-lazy-src`, `data-original`, highest-res `srcset`, `src`, plus structured JS fallbacks (`chapter_preloaded_images`, `ts_reader.params.sources`).
  - **Zero** bare `img` selector fallbacks. **Zero** destructive raw-HTML URL regexes. **Zero** `scrollToBottom` loops.

---

## 3. Lazy On-Demand `BrowserPool` (`puppeteer-core`)

Browser automation is strictly a **last-resort fallback** for JS-rendered tokens (e.g., client-rendered sites like MangaFire) or Cloudflare clearance cookies.

### 3.1 Dependency & Cross-Platform Discovery
- Use **`puppeteer-core`** (never full `puppeteer`, never deprecated `@types/puppeteer`).
- `packages/scrapers/src/browser/discover.ts` (`discoverBrowserExecutable`) resolves executables in order:
  1. Validated `PUPPETEER_EXECUTABLE_PATH` (trimmed + `existsSync` verified).
  2. **Windows** (using `path.join`, never double-escaped strings): `%ProgramFiles%`, `%ProgramFiles(x86)%`, `%LOCALAPPDATA%` checking **Microsoft Edge** (preinstalled on Win 10/11), Google Chrome, Brave, then Puppeteer cache (`chrome-win64/chrome.exe`, `chrome-win32/chrome.exe`).
  3. **macOS**: `/Applications/Google Chrome.app/...`, `/Applications/Microsoft Edge.app/...`, `/Applications/Brave Browser.app/...`, `/Applications/Chromium.app/...`, then Puppeteer cache (`chrome-mac-arm64`, `chrome-mac-x64`).
  4. **Linux**: `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser`, `microsoft-edge`, `brave-browser`, snap/flatpak paths, then Puppeteer v24 cache (`chrome-linux64/chrome`).
- Return a clear actionable error if no browser is installed when fallback is needed (do not fail HTTP-only scraping!).

### 3.2 Lifecycle & Safety Rules
- **Lazy launch**: Spawn Chromium ONLY when a provider explicitly requests `browser.withPage(...)` or `browser.harvestClearance(...)`.
- **`headless: true`** (Puppeteer v24 standard; never removed `headless: 'new'`).
- **20s launch timeout** and **`browser.on('disconnected', ...)`** handler resetting the singleton immediately so dead browsers never wedge the API.
- **2-minute idle shutdown**: Close Chromium after 120s of inactivity to return RAM to 0 MB.
- **Shutdown/launch race safety**: Coordinate `getBrowser()` and `shutdown()` with an explicit shutting-down flag so closing mid-launch never orphans a Chromium process. On Windows, terminate orphaned browser trees via `taskkill /PID <pid> /T /F` with `windowsHide: true` and timeout.
- **Safe `withPage()`**:
  - Track active pages cleanly; enforce hard deadline with **`Promise.race`** so hung handlers reject and release queue slots immediately (never rely solely on `safeClosePage()`).
  - Always clear timers, remove `request`/`response`/`abort` listeners, and close the page in `try/finally`.
  - Guard `request.abort()`/`request.continue()` with `request.isInterceptResolutionHandled()` and handle late interception races safely.
- **Single-flight `harvestClearance(provider, url, httpClient)`**:
  - Deduplicate concurrent clearance requests per provider so only **one** browser tab navigates to solve a Cloudflare challenge.
  - Wait calmly for the challenge to clear (detect cookie / DOM change); **NEVER** call `page.reload()`, which resets Cloudflare challenges.
  - Copy solved cookies + exact browser `User-Agent` into `httpClient.cookieJar`, then retry HTTP.

---

## 4. Provider-Specific Design Rules

| Provider | Strategy | Critical Fixes Required |
|---|---|---|
| **AsuraScans** | HTTP `fetch` + `cheerio` / Next.js RSC payload extraction; browser fallback only on challenge | Semantic selectors (no brittle Tailwind hex classes), fix `detailSelectors` TDZ bug, `encodeURIComponent(term)`, decimal chapter parsing, clean relative URL normalization, real `hasNextPage` check |
| **MangaGG** | Subclass of `MadaraProvider` | Scoped `.reading-content img` (remove bare `img`), fix double-escaped `sanitizeTitle` regexes, remove `scrollToBottom`, timed bounded AJAX chapter pagination |
| **Toonily** | Subclass of `MadaraProvider` (enabled; challenged pages need the page solver) | Scoped images (remove bare `img` + raw HTML URL regex), fix double-escaped regexes, remove `scrollToBottom`, add Madara AJAX chapter fallback, single-flight CF clearance (never `page.reload()`), pick highest-res `srcset` consistently |
| **MangaFire** | Browser-rendered DOM (the site's API is signed and encrypted; do not call, sign or decrypt it) | Read semantic selectors from the rendered page, preset strip mode and chapter language, one upload per chapter number (official preferred), rank same-titled series by latest chapter (fan-coloured copies stop early), fail rather than return a partial chapter or chapter list, no provider cache |

---

## 5. Image Proxying, Downloader & PDF Pipeline

### 5.1 Streaming Image Proxy (`GET /api/chapters/image`)
- **Zero Puppeteer tabs per image.** A challenged image may go to the page solver, which uses one tab ([`solver-plugins.md`](solver-plugins.md)).
- Stream directly using `ProviderHttpClient` with provider `CookieJar` and default `Referer` (when `?referer=` is omitted or validated).
- Validate URL (protocol, host allowlist, non-private IP) and every redirect hop (`redirect: 'manual'`).
- On `403` CF challenge, invoke single-flight `harvestClearance()` and retry HTTP once.
- Validate `response.ok` and raster `Content-Type` (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif` — reject HTML and `image/svg+xml`).
- Pipe `ReadableStream` directly to the response with appropriate `Cache-Control` (never buffer entire chapter images in RAM unnecessarily).

### 5.2 Chapter & PDF Downloader (`@manverse/downloader`)
- Pure `node:fs/promises` (`mkdir`, `rm`, `writeFile`, `rename`) — zero Bun `$` shell calls.
- **Atomic temp dir in `os.tmpdir()`**: Create `path.join(os.tmpdir(), 'manverse-pdf-' + randomUUID())`, build PDF cleanly, move/write to target `.pdf` path (fixes `EISDIR` when `options.path` ends with `.pdf`), and always remove temp dir in `finally`.
- Per-image 30s timeout, 3× exponential-backoff retries, full `AbortSignal` support, cookie-jar/referer headers from `ProviderHttpClient`, and extension detection via `new URL(url).pathname`.

### 5.3 PDF Generator (`@manverse/pdf`)
- **No native `sharp` / libvips.**
- Embed **JPEG** and **PNG** images directly into PDFKit without re-encoding (5–15× smaller PDFs).
- Convert **WebP** images to JPEG (quality 88) using pure-WASM `@jsquash/webp` + `@jsquash/jpeg` (zero native `.node` addons, safe across Windows/Linux/macOS compiled sidecars).
- Concurrency cap = `3` streaming pages (keep RAM low on 100+ page webtoons).
- Automatically scale or slice ultra-tall webtoon strips exceeding PDF's `14,400pt` maximum page height.
- Wire `doc.on('error')` and `stream.destroy()` on all error paths to prevent FD leaks and corrupt partial files.

---

## 6. New Provider Onboarding Checklist

Before adding or promoting any provider, verify all items:
- [ ] Metadata registered in `@manverse/core/providers` (`baseUrl`, `referer`, `allowedHosts`, `allowedImageHosts`).
- [ ] Implements `IProviderScraper` (HTTP-first, zero internal cache, zero bare `img`, zero unbounded scroll).
- [ ] Uses `encodeURIComponent`, `normalizeUrl`, `pickBestSrcset`, `parseChapterNumber`, `sanitizeTitle`.
- [ ] Offline HTML fixture tests pass for search, details, and chapter pages (zero Chromium launched).
- [ ] Image proxy streams chapter images with default `Referer` and passes SSRF tests.
- [ ] Rate-limit bucket configured in `ScraperQueue`.
- [ ] Verified live via optional `pnpm --filter @manverse/scrapers smoke:live`.
