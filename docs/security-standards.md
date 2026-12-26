# ManVerse Security Standards

Every API route, outbound HTTP call, file operation, authentication flow, and frontend HTML render MUST satisfy the controls in this document. Security regressions are release blockers.

> Related documents: [`AGENTS.md`](../AGENTS.md) · [`architecture.md`](architecture.md) · [`engineering-standards.md`](engineering-standards.md) · [`scraping-standards.md`](scraping-standards.md)

---

## 1. SSRF & Outbound Network Defense

### 1.1 Host Allowlist Matching
- **NEVER** match domains with bare `hostname.endsWith('domain.tld')` (allows `evildomain.tld`).
- Always use the shared helper:
  ```ts
  export function isHostAllowed(hostname: string, allowlist: readonly string[]): boolean {
    const normalized = hostname.toLowerCase().replace(/\.$/, '');
    return allowlist.some((allowed) => {
      const target = allowed.toLowerCase().replace(/\.$/, '');
      return normalized === target || normalized.endsWith(`.${target}`);
    });
  }
  ```

### 1.2 Protocol & Private-IP Blocking
- All user-supplied provider/chapter/series URLs (`/api/chapters/:id`, `/api/manga/provider`, `/api/manga/:id/chapters`) MUST:
  - Parse cleanly with `new URL()`.
  - Use **`https:` only** (rejects `file://`, `javascript:`, `data:`, `ftp:`, `http:` internal targets).
  - Match the target provider's configured `allowedHosts` from `@manverse/core/providers`.
- Outbound image proxy and scraper fetches MUST block private/internal destinations (including after DNS resolution where applicable):
  - Loopback: `127.0.0.0/8`, `::1`, `localhost`
  - Link-local / cloud metadata: `169.254.0.0/16`, `fe80::/10`
  - RFC1918 private ranges: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`
  - IPv6 ULA: `fc00::/7`, IPv4-mapped IPv6 (`::ffff:127.0.0.1`)
  - Unspecified: `0.0.0.0`, `::`

### 1.3 Safe Redirects & Content-Type Allowlist
- Use **`redirect: 'manual'`** on image proxy and scraper requests. Limit hops (e.g., max 5) and re-validate every `Location` URL against protocol, host allowlist, and private-IP rules before following.
- Image proxy (`GET /api/chapters/image`) MUST reject non-2xx responses and enforce an exact raster MIME allowlist:
  - Allowed: `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`
  - Explicitly rejected: `text/html`, `image/svg+xml`, `application/xhtml+xml`, `application/javascript`, etc.
- Set `X-Content-Type-Options: nosniff` on proxied image and file responses.

---

## 2. Filesystem & Download Security

- Validate `provider` in download requests using a strict Zod enum of known `Providers` — **never** `z.string()`.
- Sanitize every dynamic path segment with `sanitizePathSegment()` (`packages/core/src/paths.ts`):
  - Strip/replace Windows-illegal chars (`<>:"/\|?*` and control chars `0x00–0x1f`).
  - Trim trailing dots/spaces (Windows rejects them).
  - Guard reserved Windows device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`).
  - Never fall back to raw URLs (`https://...`) as directory names — hash or slugify safely.
- Before ANY filesystem read, write, move, or recursive delete, call `assertPathInsideDir(rootDir, targetPath)` comparing normalized `path.resolve()` outputs with trailing `path.sep` (prevents prefix-sibling traversal like `/data/downloads-evil`).
- Always use `path.basename(filePath)` (never `filePath.split('/').pop()`) and strip quotes/CR/LF when setting `Content-Disposition` headers.
- Write config/credential files with restrictive permissions (`0o600` on POSIX).
- Support HTTP `Range` / `Accept-Ranges: bytes` + `Content-Length` cleanly when serving PDFs, and reject non-numeric/invalid IDs with `400` (never pass `NaN` to DB queries).

---

## 3. Authentication, Sessions & OAuth

### 3.1 Session & JWT Design
- **Fail-fast secret**: Validate `JWT_SECRET` at server startup (not lazily on first auth request). Require strong randomness in production.
- **No OAuth tokens inside JWTs**: Store AniList `accessToken` server-side in SQLite `auth_sessions`, encrypted with **AES-256-GCM** using a key derived from `JWT_SECRET` (HKDF/SHA-256).
- **Opaque session JWT claims only**: `{ sid, sub, guestId?, isGuest, jti, iat, exp }`. Never include `anilistToken` in JWTs, redirect URLs, or `/api/auth/me` JSON responses.
- **Unique guest isolation**: Every `POST /api/auth/guest` creates a unique `guestId = randomUUID()` + `jti = randomUUID()` + `exp` (30 days). Two guests MUST never share the same JWT or library data.
- **Real logout revocation**: `POST /api/auth/logout` deletes/revokes the session row in `auth_sessions`; `requireAuth` rejects revoked or expired sessions.
- **Strict verification**: Always verify JWT signatures (HMAC) on every endpoint, including `POST /api/auth/recover`. Never trust unsigned Base64 payload decoding.
- **OpenAPI middleware wiring**: Always attach `requireAuth` via `createRoute({ middleware: [requireAuth] })`, never as the second argument of `app.openapi(route, handler, hook?)`.

### 3.2 OAuth CSRF & Redirect Protection
- **Single-use exchange code**: OAuth callbacks MUST redirect with a short-lived opaque code (`?code=<randomUUID>`, 60s TTL, single-use), NOT `?token=<jwt>`. The client exchanges it via `POST /api/auth/exchange`.
- **Signed `state`**: HMAC-SHA256 sign OAuth `state` including a CSRF nonce and timestamp; reject tampered or expired states.
- **Desktop sign-in hand-off**: the desktop app signs in through the system browser, never its own window. The client gets a random one-time ticket; only its SHA-256 goes into the signed `state`. The callback stores the outcome under that hash, and only `POST /api/auth/anilist/poll` with the ticket can collect it, once, within 10 minutes. The browser is shown a plain page with no code or token. See `api/src/services/signin-handoff.ts`.
- **No blind proxy header trust**: Ignore `X-Forwarded-Host` and `X-Forwarded-Proto` unless `TRUST_PROXY=true` AND the host matches an explicit configured allowlist (`ALLOWED_HOSTS`).
- **Strict `returnTo` allowlist**: Validate `returnTo` origins against configured `FRONTEND_URL` / allowed desktop origins (`tauri://localhost`, `http://tauri.localhost`, loopback dev ports).

### 3.3 Authorization & Internal Admin Token
- **Per-user scoping**: All `/api/downloads/*` routes verify `job.userId === currentUser.id` (or admin). Mapping mutations (`POST /api/manga/:id/map`) require authenticated user ownership checks or scoped user mappings.
- **Protected control routes**: Require either a valid internal shared token header (`X-ManVerse-Token`, compared with **`crypto.timingSafeEqual`**) or authenticated admin/settings token on:
  - `POST /api/auth/anilist/credentials`
  - `POST /api/scraper/limits`
  - `POST /api/scraper/cache/clear`
  - `POST /api/scraper/logging`, `POST /api/scraper/logging/clear`, `GET /api/scraper/logging/export`
  - `GET /api/perf/summary`, `GET /api/perf/events`, `POST /api/perf/clear`
  - `GET /api/notifications/chapters` (when invoked externally; desktop sidecar sends `X-ManVerse-Token`)
- In desktop mode, `src-tauri` generates a fresh 32-byte CSPRNG `MANVERSE_INTERNAL_TOKEN` on every launch and shares it only with the sidecar and local WebView.
- Never leak internal absolute filesystem paths (e.g., `logFile`) to unauthenticated callers.

---

## 4. Input Validation, CORS, Errors & XSS

### 4.1 Zod Validation Rules
- **Never use `z.coerce.boolean()`** for query params (`Boolean("false") === true`). Use:
  ```ts
  export const booleanQuerySchema = z
    .enum(['true', '1', 'false', '0'])
    .transform((v) => v === 'true' || v === '1');
  ```
- Under Zod v4, use **`z.partialRecord(z.enum(...), ...)`** for partial provider limit maps (never `z.record(z.nativeEnum(...), ...)`).
- Enforce `.int().positive()` on numeric IDs and explicit min/max bounds on `progress`, `score`, `notes`, `query`, `page`, and `seriesBudgetMb`.
- Handle malformed JSON bodies (`SyntaxError`) as HTTP `400 Bad Request`, never `500`.
- Use one consistent validation error code (`VALIDATION_ERROR`).

### 4.2 CORS
- **NEVER** return `Access-Control-Allow-Origin: *` alongside `Access-Control-Allow-Credentials: true`.
- **NEVER** reflect arbitrary `Origin` headers when `CORS_ORIGIN='*'`.
- Handle IPv6 brackets properly when matching loopback (`hostname === '::1' || hostname === '[::1]'`).
- Allow Tauri WebView origins explicitly (`tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`) plus configured `FRONTEND_URL` / LAN origins.
- Do not silently widen CORS to all private LAN origins in `NODE_ENV=production` unless LAN access is explicitly enabled.

### 4.3 Error Handling & Secret Redaction
- Log unexpected `500` errors with full stack traces server-side; return a generic safe message (`Internal server error`) + `requestId` to clients.
- Redact secrets in both logs and telemetry (`Bearer ...`, `token`, `access_token`, `authorization`, `client_secret`, `client_id`, `x-settings-token`, `x-manverse-token`, URL query strings, JSON fields).
- Gate `/api/docs` and `/api/openapi.json` behind `NODE_ENV !== 'production' || ENABLE_API_DOCS === 'true'`.

### 4.4 Frontend XSS
- Sanitize all third-party/API HTML (including AniList `user.about`) with **`DOMPurify.sanitize()`** before passing to `dangerouslySetInnerHTML`.
- Never execute dynamic HTML or untrusted strings via `eval`, `new Function`, or unguarded `executeJavaScript`.
