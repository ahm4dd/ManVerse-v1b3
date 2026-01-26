#!/usr/bin/env bash
set -euo pipefail

VERSION=${VERSION:-}
APPIMAGE=${APPIMAGE:-}
SETUP_EXE=${SETUP_EXE:-}
PUSH_TAG=${PUSH_TAG:-0}
SKIP_BUILD=${SKIP_BUILD:-0}
SKIP_WINDOWS=${SKIP_WINDOWS:-0}
REQUIRE_WINDOWS=${REQUIRE_WINDOWS:-0}

if [[ -z "$VERSION" ]]; then
  echo "VERSION is required. Example: VERSION=1.2.3 ./scripts/release-checklist.sh"
  exit 1
fi

if [[ "$SKIP_BUILD" != "1" ]]; then
  echo "[release] Building desktop artifacts"
  bun run build:desktop
fi

if [[ -z "$APPIMAGE" ]]; then
  APPIMAGE="desktop/dist/ManVerse-${VERSION}.AppImage"
fi

if [[ -z "$SETUP_EXE" ]]; then
  SETUP_EXE="desktop/dist/ManVerse-Setup.exe"
fi

if [[ ! -f "$APPIMAGE" ]]; then
  echo "Missing AppImage: $APPIMAGE"
  exit 1
fi

if [[ ! -f "$SETUP_EXE" ]]; then
  if [[ "$REQUIRE_WINDOWS" == "1" ]]; then
    echo "Missing setup exe: $SETUP_EXE"
    echo "Set REQUIRE_WINDOWS=0 or SKIP_WINDOWS=1 to skip winget/scoop."
    exit 1
  fi
  echo "[release] Windows installer not found; skipping winget/scoop."
  SKIP_WINDOWS=1
fi

echo "[release] Bumping packaging manifests"

SKIP_FLAGS=()
if [[ "$SKIP_WINDOWS" == "1" ]]; then
  SKIP_FLAGS+=(--skip-winget --skip-scoop)
fi

bun run bump:packaging -- \
  --version "$VERSION" \
  --appimage "$APPIMAGE" \
  --setup "$SETUP_EXE" \
  "${SKIP_FLAGS[@]}"

echo "[release] Packaging manifests updated."

echo "[release] Next steps:"
cat <<'STEPS'
- Commit packaging updates and tag the release:
  git add packaging docs README.md package.json
  git commit -m "chore(release): v<version> packaging"
  git tag v<version>
  git push origin v<version>

- The publish-repos workflow will build and publish apt/dnf repos to GitHub Pages.
- Update AUR with the contents of packaging/aur.
- Submit updated winget manifests and scoop bucket file.
STEPS

if [[ "$PUSH_TAG" == "1" ]]; then
  echo "[release] Pushing tag v${VERSION}"
  git tag "v${VERSION}"
  git push origin "v${VERSION}"
fi
