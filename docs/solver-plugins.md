# Page solver plug-ins

A page solver loads the pages and images that a provider refuses to give ManVerse's HTTP
client. It is used only after a Cloudflare challenge.

`flaresolverr` is the default when running the standalone API, while desktop app builds default to `auto` (tries FlareSolverr first and automatically falls back to `ezsolver`). If neither FlareSolverr nor a system browser is available, only challenged requests fail. Set `MANVERSE_SOLVER` when you start ManVerse to choose something else:

```bash
MANVERSE_SOLVER=ezsolver pnpm dev
MANVERSE_SOLVER=none ./ManVerse_2.1.4_amd64.AppImage
```

A value set while running `pnpm build:desktop` becomes that build's default.

## Choosing one

Set these on the API process (the desktop app passes them on to its sidecar):

| Variable | Default | Description |
|---|---|---|
| `MANVERSE_SOLVER` | `flaresolverr` (`auto` in desktop) | `flaresolverr`, `ezsolver`, `auto`, or `none` |
| `MANVERSE_SOLVER_URL` | `http://127.0.0.1:8191` | Server for `flaresolverr` (`FLARESOLVERR_URL` also works) |
| `MANVERSE_SOLVER_VISIBLE` | `false` | Set to `true` to show the `ezsolver` browser window for debugging |
| `MANVERSE_SOLVER_HEADLESS` | auto | Set to `true` to force `--headless=new` (`false` forces a visible window) |

The API prints `ManVerse page solver: <name>` when it starts.

- **`flaresolverr`** is any server that speaks the API below, so a rewrite plugs in by changing the
  URL. Image fetching and real status codes need the patched copy in `EzSolver/FlareSolverr`; the
  published FlareSolverr image has neither.
- **`ezsolver`** runs inside the API process with **no Docker container or external server**. On
  Windows, macOS, and desktop Linux it launches your system Chrome/Edge/Brave as a real headful
  browser kept off-screen (or inside a private `Xvfb` display on Linux when available), preserving
  real TLS/GPU/Cloudflare solving without popping up over your app. Displayless Linux servers
  without `Xvfb` fall back cleanly to `--headless=new`.
- **`auto`** tries `flaresolverr` first and seamlessly falls back to `ezsolver` if FlareSolverr is
  not running locally.

```bash
docker build -t flaresolverr-local EzSolver/FlareSolverr
docker run -d --name flaresolverr -p 127.0.0.1:8191:8191 flaresolverr-local
pnpm dev
```

Keep the solver reachable from your own machine only: it fetches any URL it is given.

If ManVerse itself runs in Docker Compose, `127.0.0.1` is its own container: set
`MANVERSE_SOLVER_URL` to an address that container can reach.

## Testing a solver

Run this before plugging in a new or rewritten solver. It serves its own test pages, so no
provider is contacted.

```bash
MANVERSE_SOLVER=flaresolverr SOLVER_TEST_HOST=host.docker.internal node scripts/test-solver.ts
MANVERSE_SOLVER=ezsolver node scripts/test-solver.ts
```

`SOLVER_TEST_HOST` is only for a solver in a container. Then check real sites with
`node scripts/test-providers-live.ts`.

## API a server must implement

`POST /v1` with a JSON body. Every reply has `status` (`ok` or `error`), `message`, and on success
a `solution`. Requests that share a `session` must not overlap; ManVerse sends them one at a time.

| `cmd` | Request fields | `solution` |
|---|---|---|
| `request.get` | `url`, `session`, `session_ttl_minutes`, `maxTimeout` (ms) | `url`, `status`, `response` (HTML) |
| `request.post` | as above, plus `postData` (form encoded) | as above |
| `request.resource` | as `request.get`, plus optional `pageUrl` (referrer) | `url`, `status`, `headers["content-type"]`, `response` (base64) |
| `sessions.destroy` | `session` | none |

- `status` is the HTTP status the browser received, after any check has passed.
- `url` is the final address after redirects. ManVerse rejects it if it is not an allowed host.
- `response` is empty when the server sent no body (pages) or the status is not 2xx (resources).

## Known limit

The browser follows redirects itself, so ManVerse checks the final address of a solved page or
image, not every hop. Its own HTTP requests still check every hop.
