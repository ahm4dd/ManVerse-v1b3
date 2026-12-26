# Desktop Distribution & Release Pipeline (Maintainers)

This document explains how ManVerse builds, signs, and publishes cross-platform Tauri v2 desktop installers, Linux APT/DNF repositories, and external package manager manifests (AUR, Winget, Scoop).

---

## CI & Release Workflows

- **Continuous Integration ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):** Runs on every push to `main` and every pull request:
  1. `verify-js` — `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test`, tooling tests (`build-sidecar.test.ts`, `bump-packaging.test.ts`), `pnpm build:app`, frontend bundle isolation check, and `bash -n` syntax checks on all shell scripts.
  2. `verify-rust` — `cargo test --manifest-path src-tauri/Cargo.toml` on both **Ubuntu 24.04** and **Windows**.
  3. `verify-sidecar-and-docker` — native `bun build --compile` baseline sidecar compilation with `/health` smoke check and `docker build -t manverse:ci .`.
- **Unified Release ([`.github/workflows/release.yml`](../.github/workflows/release.yml)):** Runs on `v*` tag pushes or manual `workflow_dispatch`:
  1. `verify` — workspace checks, frontend build, and Rust tests.
  2. `build` matrix (4 native targets, all x64 sidecars compiled with `-baseline`):
     - `windows-latest` (`x86_64-pc-windows-msvc`) → NSIS `.exe` + `.msi`
     - `ubuntu-24.04` (`x86_64-unknown-linux-gnu`) → `.deb`, `.rpm`, `.AppImage`
     - `macos-latest` (`aarch64-apple-darwin`) → `.dmg`, `.app`
     - `macos-latest` (`x86_64-apple-darwin`) → `.dmg`, `.app` (cross-compiled sidecar, `--skip-smoke`)
  3. `publish-repos` — downloads the **exact** built bundles (no duplicate divergent Linux build), generates and attaches `SHA256SUMS.txt` to the GitHub Release, builds signed APT & DNF repositories with `scripts/publish-linux-repos.sh`, and deploys to GitHub Pages via GitHub Actions.

---

## Required GitHub Setup & Secrets

Enable **GitHub Pages** in repository settings with **Source: GitHub Actions**.

Add these secrets under **Settings → Secrets and variables → Actions**:

- **APT/DNF repository signing** (required when publishing `.deb`/`.rpm` repos):
  - `MANVERSE_GPG_PRIVATE_KEY` — ASCII-armored private key
  - `MANVERSE_GPG_KEY_ID` — key fingerprint or long key ID
  - `MANVERSE_GPG_PASSPHRASE` — optional passphrase
- **In-app updater signing** (optional — releases still build without updater artifacts when omitted):
  - Generate with: `pnpm tauri signer generate -w ~/.tauri/manverse.key`
  - `TAURI_SIGNING_PRIVATE_KEY`
  - `TAURI_SIGNING_PUBLIC_KEY`
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`

Generate a repo GPG signing key:

```bash
gpg --quick-gen-key "ManVerse Repo (packages)" default default 0
gpg --armor --export > public.key
gpg --armor --export-secret-keys > private.key
```

Store `private.key` in `MANVERSE_GPG_PRIVATE_KEY`. `scripts/publish-linux-repos.sh` exports `public.key` into the published repo root automatically.

---

## Local Desktop Build Prerequisites

Only needed if compiling native installers locally instead of using GitHub Actions (end users installing release packages do not need any `-dev` libraries, Rust, or Bun):

Run the automated setup script (supports Debian/Ubuntu `apt-get`, Fedora/RHEL `dnf`, Arch `pacman`, and macOS Xcode CLT checks, plus `rustup` and Bun installation):

```bash
pnpm setup:desktop             # install missing system libs, Rust, and Bun
pnpm setup:desktop -- --check  # read-only check
```

On Debian/Ubuntu, `pnpm setup:desktop` installs:
`libwebkit2gtk-4.1-dev libdbus-1-dev pkg-config build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev rpm patchelf`.

Build locally:

```bash
pnpm build:sidecar    # compiles baseline sidecar + runs /health smoke check
pnpm build:desktop    # builds sidecar + Tauri v2 bundles in src-tauri/target/release/bundle/
```

---

## Cutting a Release

1. Sync version across `package.json`, `api/src/index.ts`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`:

```bash
pnpm version:sync -- --set 3.0.0
git add package.json api/src/index.ts src-tauri/tauri.conf.json src-tauri/Cargo.toml
git commit -m "chore(release): v3.0.0"
git tag v3.0.0
git push origin main v3.0.0
```

2. Wait for `.github/workflows/release.yml` to finish uploading bundles, `latest.json`, `SHA256SUMS.txt`, and deploying the APT/DNF GitHub Pages repos.

3. Update AUR, Winget, and Scoop manifests using the real hashes from `SHA256SUMS.txt`:

```bash
pnpm bump:packaging -- \
  --version 3.0.0 \
  --deb-sha <sha256-of-ManVerse_3.0.0_amd64.deb> \
  --setup-sha <sha256-of-ManVerse_3.0.0_x64-setup.exe>
```

You can also pass local artifact paths (`--deb <path>` / `--setup <path>`), or run `--dry-run` to validate inputs without writing files.

---

## External Package Managers

### AUR (`manverse-bin`)

`packaging/aur/PKGBUILD` uses `license=('Apache-2.0')` and extracts the native binary directly from `ManVerse_<version>_amd64.deb` (no `fuse2` dependency). `scripts/bump-packaging.ts` regenerates both `PKGBUILD` and `.SRCINFO` cleanly with real SHA256 hashes for static files.

To download the published `.deb`, bump `packaging/aur`, and sync/push to an AUR checkout:

```bash
VERSION=3.0.0 AUR_DIR=../manverse-bin pnpm release:aur
# or push automatically:
VERSION=3.0.0 AUR_DIR=../manverse-bin PUSH_AUR=1 pnpm release:aur
```

### Winget & Scoop

- **Winget:** Submit the updated manifests in `packaging/winget/` (`ManVerse.yaml`, `ManVerse.locale.en-US.yaml`, `ManVerse.installer.yaml`) to `https://github.com/microsoft/winget-pkgs`.
- **Scoop:** Publish `packaging/scoop/manverse.json` to your Scoop bucket repo. It uses `$dir`-relative shortcuts (`ManVerse.exe`), silent `/D=$dir` install, and a clean `uninstall.exe` entry.

### Local Helpers

- `VERSION=3.0.0 pnpm release:checklist` — builds Tauri bundles locally and bumps manifests (supports `SKIP_WINDOWS=1`, `SKIP_BUILD=1`).
- `VERSION=3.0.0 AUR_DIR=../manverse-bin PUSH_AUR=1 PUSH_TAG=1 pnpm release:all` — full scripted release flow (stages all version-bumped files).
