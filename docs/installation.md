# Desktop & Self-Hosted Installation

This page covers official installers, package managers, and system dependencies for Windows, macOS, Linux, WSL, and self-hosted deployments.

> **End users do not need build tools or `-dev` packages.** Packaged installers (`.deb`, `.rpm`, `.exe`, `.msi`, `.dmg`) declare or bundle all runtime libraries automatically. Only contributors compiling from source need `pnpm setup:desktop`.

## Windows

Recommended (Winget):

```powershell
winget install --id Ahm4dd.ManVerse
```

Alternative (Scoop):

```powershell
scoop bucket add manverse https://github.com/ahm4dd/scoop-manverse
scoop install manverse
```

Manual installers from GitHub Releases:
- NSIS installer: `ManVerse_<version>_x64-setup.exe`
- MSI installer: `ManVerse_<version>_x64_en-US.msi`

In-app updates are supported on Windows via signed `latest.json` artifacts.

## macOS

Manual installers from GitHub Releases:
- Apple Silicon (arm64): `ManVerse_<version>_aarch64.dmg`
- Intel (x64): `ManVerse_<version>_x64.dmg`

Open the `.dmg` and drag **ManVerse** into **Applications**. In-app updates are supported on macOS.

## Linux

Packages are currently built for `x86_64` (`amd64`).

### Debian/Ubuntu (apt repo)

One-line install (after the GitHub Pages repo is published):

```bash
curl -fsSL https://ahm4dd.github.io/ManVerse/install.sh | sudo bash
```

Manual repo setup:

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://ahm4dd.github.io/ManVerse/public.key | sudo gpg --dearmor --yes -o /usr/share/keyrings/manverse.gpg

echo "deb [arch=amd64 signed-by=/usr/share/keyrings/manverse.gpg] https://ahm4dd.github.io/ManVerse/deb stable main" | \
  sudo tee /etc/apt/sources.list.d/manverse.list > /dev/null

sudo apt update
sudo apt install manverse
```

### Fedora/RHEL (dnf repo)

One-line install (supports both `dnf4` and Fedora 41+ `dnf5`):

```bash
curl -fsSL https://ahm4dd.github.io/ManVerse/install.sh | sudo bash
```

Manual repo setup:

```bash
sudo tee /etc/yum.repos.d/manverse.repo > /dev/null <<'REPO'
[manverse]
name=ManVerse
baseurl=https://ahm4dd.github.io/ManVerse/rpm
enabled=1
gpgcheck=0
repo_gpgcheck=1
gpgkey=https://ahm4dd.github.io/ManVerse/public.key
REPO

sudo dnf install manverse
```

Individual RPMs are not separately `rpmsign`'d; repository metadata is GPG-verified via `repomd.xml.asc` (`repo_gpgcheck=1`).

### Arch/Manjaro (AUR)

```bash
yay -S manverse-bin
```

`manverse-bin` extracts the native Tauri binary and desktop files directly from the official `ManVerse_<version>_amd64.deb` release (no AppImage FUSE wrapper required).

### Manual installers

- **Debian/Ubuntu (`.deb`):** automatically installs system dependencies.
  ```bash
  sudo apt install ./ManVerse_<version>_amd64.deb
  ```
- **Fedora/RHEL (`.rpm`):** automatically installs system dependencies.
  ```bash
  sudo dnf install ./ManVerse-<version>-1.x86_64.rpm
  ```
- **AppImage (portable):**
  ```bash
  chmod +x ManVerse_<version>_amd64.AppImage
  ./ManVerse_<version>_amd64.AppImage
  ```

If you use the AppImage on a minimal Linux install, ensure Tauri WebKitGTK 4.1 runtime libraries are installed:

```bash
# Ubuntu 24.04+ / Debian
sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0t64 libayatana-appindicator3-1 librsvg2-2

# Older Ubuntu/Debian (pre-t64 transition)
sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 librsvg2-2
```

If FUSE is unavailable (for example in some WSL or container environments), run:

```bash
APPIMAGE_EXTRACT_AND_RUN=1 ./ManVerse_<version>_amd64.AppImage
```

### WSL (Windows Subsystem for Linux)

WSL desktop builds require WSLg (GUI support). If you run WSL without GUI support, use the Docker or standalone Node.js 22+ server mode below instead.

## Provider Requirements & System Browser

ManVerse installers do not bundle a separate Chromium browser binary. Depending on the source provider:

- **AsuraScans:** pure HTTP requests (`fetch` + `cheerio`), works without any browser installed.
- **MangaFire:** renders dynamic pages lazily via `puppeteer-core` using your system **Microsoft Edge** (built into Windows 10/11), **Google Chrome**, **Chromium**, or **Brave**.
- **Toonily & MangaGG:** sit behind Cloudflare Managed Challenges. Desktop builds default to `MANVERSE_SOLVER=auto` (tries optional FlareSolverr on `http://127.0.0.1:8191`, otherwise uses built-in local browser challenge solving via Edge/Chrome/Brave). Headless Docker/self-hosted servers should install Chromium (`PUPPETEER_EXECUTABLE_PATH`) or run FlareSolverr if they need Cloudflare-protected sources.

## Docker & Standalone Server

You can run ManVerse headlessly on any Linux/macOS/Windows host without installing the desktop shell:

```bash
# Docker Compose (serves UI + API on port 3001)
JWT_SECRET="$(openssl rand -hex 32)" docker compose up -d
```

See [self-hosting-quick-start.md](self-hosting-quick-start.md) and [self-hosting-production.md](self-hosting-production.md) for full details.

## Updates

- **Windows & macOS:** automatic in-app updates via signed `latest.json`.
- **Linux AppImage:** in-app updates are enabled when `$APPIMAGE` is set and writable by the current user.
- **apt / dnf / AUR:** ManVerse detects package-manager installs, reports `managed` status in Settings, and skips background downloads so updates arrive cleanly through your OS package manager.
