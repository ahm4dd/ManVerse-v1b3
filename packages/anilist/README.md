# `@manverse/anilist`

AniList GraphQL client for ManVerse. Provides OAuth helpers, guest browsing, manga search, list management, progress tracking, and favorites with Zod validation and a serialized FIFO rate limiter.

## Installation

Install workspace dependencies from the repo root:

```bash
pnpm install
```

## Setup

1. Go to `https://anilist.co/settings/developer` and create a client.
2. Set the Redirect URI to match your API callback:
   - Local default: `http://localhost:3001/api/auth/anilist/callback`
3. Configure `ANILIST_CLIENT_ID` and `ANILIST_CLIENT_SECRET` in `api/.env` (or in desktop **Settings → AniList setup**).

## Verification

```bash
pnpm --filter @manverse/anilist typecheck
pnpm --filter @manverse/anilist test
```

## Architecture

- Zod v4 schemas for GraphQL payloads and nullable fields
- Serialized FIFO `RateLimiter` respecting AniList rate-limit headers
- Retry logic honoring `Retry-After` with explicit request timeouts (skips non-429 4xx errors)
- Node.js 22+ strip-only TypeScript and Bun compatible

## License

Apache-2.0. See root [LICENSE](../../LICENSE).
