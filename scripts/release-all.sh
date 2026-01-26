#!/usr/bin/env bash
set -euo pipefail

VERSION=${VERSION:-}
AUR_DIR=${AUR_DIR:-}
SKIP_WINDOWS=${SKIP_WINDOWS:-1}
SKIP_RPM=${SKIP_RPM:-0}
PUSH_AUR=${PUSH_AUR:-0}
PUSH_TAG=${PUSH_TAG:-0}

if [[ -z "$VERSION" ]]; then
  echo "VERSION is required. Example: VERSION=2.0.0 AUR_DIR=../manverse-bin ./scripts/release-all.sh"
  exit 1
fi

if [[ ! -d ".git" ]]; then
  echo "Run this from the ManVerse repo root."
  exit 1
fi

echo "[release] Syncing version to ${VERSION}"
bun run version:sync -- --set "$VERSION"

echo "[release] Building desktop artifacts and updating packaging manifests"
VERSION="$VERSION" SKIP_WINDOWS="$SKIP_WINDOWS" SKIP_RPM="$SKIP_RPM" RELEASE_ALL=1 PUSH_TAG=0 bun run release:checklist

echo "[release] Committing release artifacts"
git add package.json app/package.json api/package.json desktop/package.json packages/*/package.json docs/ README.md packaging/ scripts/ .github/workflows
if ! git diff --cached --quiet; then
  git commit -m "chore(release): v${VERSION}"
fi

if [[ "$PUSH_TAG" == "1" ]]; then
  if git rev-parse "v${VERSION}" >/dev/null 2>&1; then
    echo "[release] Tag v${VERSION} already exists; skipping tag creation."
    git push origin "v${VERSION}" || true
  else
    echo "[release] Tagging v${VERSION}"
    git tag "v${VERSION}"
    git push origin main "v${VERSION}"
  fi
else
  echo "[release] Skipping tag push (set PUSH_TAG=1 to publish apt/dnf)"
fi

if [[ -n "$AUR_DIR" ]]; then
  echo "[release] Publishing to AUR"
  VERSION="$VERSION" AUR_DIR="$AUR_DIR" PUSH_AUR="$PUSH_AUR" bun run release:aur
else
  echo "[release] AUR_DIR not set; skipping AUR publish"
fi

cat <<'EOF2'
[release] Done.
- If you skipped tag push, run: git tag v<VERSION> && git push origin main v<VERSION>
- If you skipped AUR push, run: VERSION=<VERSION> AUR_DIR=../manverse-bin PUSH_AUR=1 bun run release:aur
EOF2
