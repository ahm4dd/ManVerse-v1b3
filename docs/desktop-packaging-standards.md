# ManVerse Desktop (Tauri v2), Sidecar & Packaging Standards

This document governs `src-tauri/`, sidecar compilation (`scripts/build-sidecar.ts`), self-hosting (`Dockerfile`, `docker-compose.yml`), CI/CD workflows (`.github/workflows/`), and OS package managers (Winget, Scoop, APT, DNF, AUR).

> Related documents: [`AGENTS.md`](../AGENTS.md) · [`architecture.md`](architecture.md) · [`security-standards.md`](security-standards.md) · [`revamp-roadmap.md`](revamp-roadmap.md)

---

## 1. Tauri v2 Rust Shell Layout (`src-tauri/`)

Replace the legacy Electron monolith (`desktop/main.cjs`, 1,713 lines) with focused, testable Rust modules:

```text
src-tauri/
  Cargo.toml
  tauri.conf.json
  capabilities/default.json
  icons/
  binaries/                         # gitignored; populated by scripts/build-sidecar.ts
    manverse-api-<target-triple>[.exe]
  src/
    main.rs                         # entrypoint, plugin registration, single-instance guard
    lib.rs                          # app builder, lifecycle hooks
    sidecar.rs                      # Job Object/PG, port picker, health probe, bounded restart
    tray.rs                         # System Tray icon ("Open", "Check Chapters", "Quit")
    settings.rs                     # atomic settings.json load/save (batch updates)
    lan.rs                          # LAN IP detection, bind config, health check
    notifier.rs                     # scheduled chapter release checks + native notifications
    updater.rs                      # format-aware Tauri updater (disabled on deb/rpm/AUR)
    logging.rs                      # rotating desktop logs + support bundle zip export
    commands.rs                     # typed Tauri IPC commands matching app/lib/desktop.ts
```

### Required Tauri v2 Plugins
- `tauri-plugin-shell` — spawns the compiled `manverse-api` sidecar (`bundle.externalBin`).
- `tauri-plugin-single-instance` — prevents duplicate instances colliding on SQLite WAL or ports (focuses existing window instead).
- `tauri-plugin-notification` — native OS notifications.
- `tauri-plugin-autostart` — only writes OS startup entry when setting actually **changes** (never touches Windows Registry on every boot).
- `tauri-plugin-updater` — signed native auto-updates.
- `tauri-plugin-opener` — opens external URLs/log folders safely.
- `tauri-plugin-dialog` — native dialogs.
- `tauri-plugin-deep-link` — registers `manverse://` protocol for clean OAuth callbacks.

---

## 2. Sidecar Compilation & Process Safety

### 2.1 Single-File Baseline Executables (`scripts/build-sidecar.ts`)
- Compile `api/src/sidecar.ts` (desktop defaults, then `server.ts`) using `bun build --compile` with **`-baseline`** targets on x64 to guarantee compatibility with non-AVX2 CPUs (preventing `0xC000001D` on Windows and `SIGILL` on Linux):
  - Windows x64 → `--target=bun-windows-x64-baseline` → `manverse-api-x86_64-pc-windows-msvc.exe`
  - Linux x64 → `--target=bun-linux-x64-baseline` → `manverse-api-x86_64-unknown-linux-gnu`
  - Linux ARM64 → `--target=bun-linux-arm64` → `manverse-api-aarch64-unknown-linux-gnu`
  - macOS ARM64 → `--target=bun-darwin-arm64` → `manverse-api-aarch64-apple-darwin`
  - macOS x64 → `--target=bun-darwin-x64-baseline` → `manverse-api-x86_64-apple-darwin`
- Verify NO loose `node_modules` or uncompiled `.ts` files are packed into desktop installers.
- Verify compiled sidecar executes cleanly with a `--healthcheck` / startup-and-exit smoke test in CI.

### 2.2 Windows & Unix Process Supervision (`src-tauri/src/sidecar.rs`)
- **Dynamic free port selection**: Attempt preferred port (`3001`); if occupied, bind an ephemeral free port (`0`) on `127.0.0.1` so ManVerse **never** connects to a rogue process listening on 3001.
- **Explicit host matching**: Healthcheck probe URL MUST match the actual bound host (`127.0.0.1` or selected LAN IP — never hardcoded `localhost` which can resolve to `::1` while bound to `127.0.0.1`).
- **Win32 Job Object (`windows-sys`)**: On Windows, assign the spawned sidecar to a Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Even if the Tauri process is hard-killed (`taskkill /F` / crash), Windows guarantees the sidecar and any fallback browser children terminate immediately.
- **Unix process group**: Spawn in its own process group; send `SIGTERM` on shutdown, escalating to `SIGKILL` after grace period.
- **Parent-death detection**: Hold the sidecar's stdin pipe open and set `MANVERSE_EXIT_ON_STDIN_CLOSE=true`, so the sidecar shuts itself down if the app panics, is killed, or `tauri dev` is interrupted.
- **Run by hand**: With no `JWT_SECRET`, the compiled binary reuses the desktop `settings.json` secret or creates an owner-only `jwt-secret` file in the config directory, and listens on loopback only. The Node server and Docker image still require `JWT_SECRET`.
- **No console window flashes**: On Windows, spawn with `CREATE_NO_WINDOW` (`0x08000000`) / `windowsHide`.
- **Environment passed to sidecar**: Always pass `MANVERSE_DATA_DIR`, `MANVERSE_CACHE_DIR`, `MANVERSE_LOG_DIR`, `MANVERSE_DOWNLOAD_PATH`, `PORT`, `MANVERSE_API_HOST`, `CORS_ORIGIN`, `JWT_SECRET`, `MANVERSE_INTERNAL_TOKEN` (fresh 32-byte CSPRNG hex per launch), `MANVERSE_SERVE_UI=true` + `MANVERSE_UI_DIR` (when LAN access is enabled), and AniList credentials.
- **Readiness & bounded restart policy**:
  - Probe `GET /health` with a 2s per-request timeout until ready.
  - On unexpected crash, restart with exponential backoff up to a **hard cap of 5 restarts within 60 seconds**; beyond that, stop looping and emit `manverse:api-status` (`state: 'crashed'`) to show a clear user dialog with logs/retry button.
  - Protect `restart()` with an async mutex. Batch settings updates (`updateSettings(partial)`) restart the sidecar **at most once** (never 3 consecutive restarts when saving AniList Client ID + Secret + Redirect URI).
- **Safe logging**: Never pipe stdout and stderr to the same writable handle with auto-end (causes `ERR_STREAM_WRITE_AFTER_END`). Drain both asynchronously line-by-line with bounded ring buffers and Windows-safe rotation (`EPERM`/`EBUSY` resilient).

### 2.3 System Tray & Background Notifier
- Quitting is final: once the app is closing, neither the crash watcher nor a settings change may start the sidecar again. Stopping closes the sidecar's stdin, waits, then forces it, on every platform.
- `SIGINT`, `SIGTERM` and `SIGHUP` become a normal quit.
- Close hides to tray only when a tray host exists (Linux: `org.kde.StatusNotifierWatcher`); otherwise it quits.
- The first chapter check runs a minute after launch, then at the configured interval; settings changes apply without a restart.
- When `notifierEnabled` is `true` and the user closes the window, minimize/hide to the **System Tray** with menu actions: **Open ManVerse**, **Check for New Chapters**, **Quit**.
- Never allow a hidden background mode without a visible tray icon to reopen or quit.

---

## 3. LAN Sharing & Standalone Self-Hosting

- **Single-port LAN serving**: When LAN access is enabled in desktop mode, the sidecar API serves `app/dist` static files directly via Hono `serveStatic` (proper MIME types including `.webp`/`.woff2`, `Cache-Control`, trailing-`path.sep` traversal guard, async I/O, zero `decodeURIComponent` crashes) — exposing one clean URL (`http://<lan-ip>:<port>`).
- **Standalone Node 22+ server**: `pnpm --filter manverse build && pnpm --filter @manverse/api start` runs cleanly on Node 22+ using `node:sqlite` and `@hono/node-server`.
- **Docker**: Multi-stage `node:22-slim` `Dockerfile` + `docker-compose.yml` exposing a single port, persisting `/data` (`MANVERSE_DATA_DIR=/data`, `MANVERSE_LOG_DIR=/data/logs`, `MANVERSE_DOWNLOAD_PATH=/data/downloads`, `MANVERSE_CACHE_DIR=/data/cache`), with a `HEALTHCHECK` against `/health`.

---

## 4. Auto-Updater Rules

- Enable Tauri updater **only** on self-updatable package formats:
  - Windows NSIS / MSI
  - macOS `.app` / DMG
  - Linux AppImage **when `$APPIMAGE` is set and writable by the current user**
- On `.deb`, `.rpm`, and root-owned AUR/system packages, disable background downloads and report `state: 'managed'` (managed by OS package manager) so users never get repeated `EACCES` errors or wasted 200 MB downloads.
- Never block `quitAndInstall()` with `event.preventDefault()` + hard `exit(0)`.
- Emit real signed `latest.json` artifacts from CI (never leave `'available'` state deadlocked).

---

## 5. Cross-Platform CI/CD & Package Managers

### 5.1 Unified Release Pipeline (`.github/workflows/release.yml`)
1. **`verify` job**: `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm -r test`, `pnpm --filter manverse build`, `cargo check` / `cargo test`.
2. **`build` matrix** (`windows-latest` x64, `ubuntu-24.04` x64, `macos-latest` arm64 & x64):
   - Compile baseline sidecar for that runner's Rust target triple.
   - Build Tauri v2 bundles (Windows: NSIS + MSI; Linux: AppImage + `.deb` + `.rpm`; macOS: `.dmg` + `.app`) and upload artifacts + signed `latest.json`.
3. **`publish-repos` job** (depends on `build`): Downloads the **exact** `.deb`/`.rpm` artifacts produced by step 2 (zero duplicate divergent builds!) and publishes APT/DNF repos + updates Winget/Scoop/AUR manifests with verified SHA256 hashes.

### 5.2 Deterministic Space-Free Filenames
- Never emit installers with spaces (breaks Winget/Scoop/URL encoding). Use consistent patterns such as:
  - Windows: `ManVerse_<ver>_x64-setup.exe`, `ManVerse_<ver>_x64_en-US.msi`
  - Linux: `ManVerse_<ver>_amd64.deb`, `ManVerse_<ver>_x86_64.rpm`, `ManVerse_<ver>_amd64.AppImage`
  - macOS: `ManVerse_<ver>_aarch64.dmg`, `ManVerse_<ver>_x64.dmg`

### 5.3 Package Manager Correctness Rules
- **APT (`scripts/publish-linux-repos.sh`)**:
  - Run `dpkg-scanpackages` **from inside `$DEB_REPO`** (`cd "$DEB_REPO" && dpkg-scanpackages --arch amd64 pool/main /dev/null`) so `Filename:` is `pool/main/...` (NEVER `repo/deb/pool/main/...` which 404s).
  - Use one consistent keyring path across `install.sh` and docs: `/usr/share/keyrings/manverse.gpg`.
  - Guard `export_public_key` when `GPG_KEY_ID` is unset (safe under `set -u`).
- **DNF**:
  - Either sign `.rpm` files (`rpmsign`) when `gpgcheck=1`, OR explicitly keep `gpgcheck=0` + `repo_gpgcheck=1` consistently across `manverse.repo`, `install.sh`, and docs.
  - Support both `dnf4` (`dnf config-manager --add-repo`) and Fedora 41+ `dnf5` (`dnf config-manager addrepo --from-repofile=`).
- **Debian Dependencies**: Include Ubuntu 24.04+ `t64` library alternatives (`libasound2t64 | libasound2`, `libgtk-3-0t64 | libgtk-3-0`, etc.). Tauri's Linux bundler handles modern WebKitGTK 4.1 dependencies cleanly.
- **Winget & Scoop**:
  - Never ship literal `__VERSION__`, `__SETUP_EXE__`, or `__SHA256__` placeholders on `main` / releases.
  - Scoop manifests MUST use `$dir`-relative shortcuts (never `$env:ProgramFiles`) and include a clean `uninstaller` or use portable zip/MSI extraction.
- **AUR**:
  - SPDX license identifier: `license=('Apache-2.0')`.
  - Package native extracted binary (from `.deb`/tarball) rather than wrapping a `fuse2` AppImage.
  - Generate `.SRCINFO` cleanly (never fragile regex edits).
- **Package Manager / Lockfile Rule**:
  - Always use `pnpm install --frozen-lockfile` in CI.
  - Never run `bun` without specifying a pinned version in CI; never spawn `.cmd` files on Windows without `shell: true`.
  - Release scripts must not depend on non-standard tools (`rg`) without checking availability, and must `git add` every version-bumped file.
