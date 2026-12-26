#!/usr/bin/env bash
set -euo pipefail

VERSION=${VERSION:-}
DEB_FILE=${DEB_FILE:-}
SETUP_EXE=${SETUP_EXE:-}
PUSH_TAG=${PUSH_TAG:-0}
SKIP_BUILD=${SKIP_BUILD:-0}
SKIP_WINDOWS=${SKIP_WINDOWS:-0}
REQUIRE_WINDOWS=${REQUIRE_WINDOWS:-0}
RELEASE_ALL=${RELEASE_ALL:-0}
ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

if [[ -z "$VERSION" ]]; then
  echo "VERSION is required. Example: VERSION=2.0.3 ./scripts/release-checklist.sh"
  exit 1
fi

if [[ "$SKIP_BUILD" != "1" ]]; then
  echo "[release] Building Tauri desktop artifacts"
  pnpm build:desktop
fi

BUNDLE_DIR="$ROOT_DIR/src-tauri/target/release/bundle"

if [[ -z "$DEB_FILE" ]]; then
  DEB_FILE="$BUNDLE_DIR/deb/ManVerse_${VERSION}_amd64.deb"
fi

if [[ -z "$SETUP_EXE" ]]; then
  SETUP_EXE="$BUNDLE_DIR/nsis/ManVerse_${VERSION}_x64-setup.exe"
fi

if [[ ! -f "$DEB_FILE" ]]; then
  echo "Missing .deb bundle: $DEB_FILE"
  exit 1
fi

if [[ ! -f "$SETUP_EXE" ]]; then
  if [[ "$REQUIRE_WINDOWS" == "1" ]]; then
    echo "Missing Windows setup exe: $SETUP_EXE"
    echo "Set REQUIRE_WINDOWS=0 or SKIP_WINDOWS=1 to skip winget/scoop."
    exit 1
  fi
  echo "[release] Windows installer not found; skipping winget/scoop."
  SKIP_WINDOWS=1
fi

echo "[release] Bumping packaging manifests"

BUMP_ARGS=(--version "$VERSION" --deb "$DEB_FILE")
if [[ "$SKIP_WINDOWS" == "1" ]]; then
  BUMP_ARGS+=(--skip-winget --skip-scoop)
else
  BUMP_ARGS+=(--setup "$SETUP_EXE")
fi

pnpm bump:packaging -- "${BUMP_ARGS[@]}"

echo "[release] Packaging manifests updated."

cat <<'STEPS'
[release] Next steps:
- Commit packaging updates and tag the release:
  git add package.json api/src/index.ts src-tauri/tauri.conf.json src-tauri/Cargo.toml packaging docs README.md
  git commit -m "chore(release): v<version> packaging"
  git tag v<version>
  git push origin main v<version>

- The Release GitHub Actions workflow builds Windows/Linux/macOS bundles, uploads latest.json + SHA256SUMS.txt, and publishes APT/DNF repos to GitHub Pages.
- Update AUR with the contents of packaging/aur (or run scripts/release-aur.sh).
- Submit updated Winget manifests and Scoop bucket file.
STEPS

if [[ "$PUSH_TAG" == "1" && "$RELEASE_ALL" != "1" ]]; then
  echo "[release] Pushing tag v${VERSION}"
  git tag "v${VERSION}"
  git push origin "v${VERSION}"
fi
