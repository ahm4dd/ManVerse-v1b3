# ManVerse Frontend (`app/`)

React 18 + Vite frontend for ManVerse. This package is part of the `pnpm` workspace and depends only on browser-safe `@manverse/core` metadata (never server-only scraper/database packages).

## Run locally

From the repo root:

```bash
pnpm install
pnpm dev:app
```

When running the frontend separately from the API, `VITE_API_URL` defaults to `http://localhost:3001` (set in `app/.env.local` if needed). In single-port deployments (Docker or desktop LAN mode), leave `VITE_API_URL` unset.

## Verify & build

```bash
pnpm --dir app typecheck
pnpm --dir app test
pnpm --dir app build
```

For full documentation, see the root [README.md](../README.md).
