#!/usr/bin/env bash
set -euo pipefail

VERSION=${VERSION:-}
AUR_DIR=${AUR_DIR:-}
PUSH_AUR=${PUSH_AUR:-0}
DEB_URL=${DEB_URL:-}
WAIT_SECONDS=${WAIT_SECONDS:-120}
WAIT_INTERVAL=${WAIT_INTERVAL:-5}
MIN_BYTES=${MIN_BYTES:-1048576}

if [[ -z "$VERSION" ]]; then
  echo "VERSION is required. Example: VERSION=2.0.3 AUR_DIR=../manverse-bin ./scripts/release-aur.sh"
  exit 1
fi

if [[ -z "$DEB_URL" ]]; then
  DEB_URL="https://github.com/ahm4dd/ManVerse-v1b3/releases/download/v${VERSION}/ManVerse_${VERSION}_amd64.deb"
fi

TMP_DIR=$(mktemp -d)
DEB_PATH="$TMP_DIR/ManVerse_${VERSION}_amd64.deb"

cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm is required to run bump-packaging. Install pnpm first."
  exit 1
fi

if ! command -v sha256sum >/dev/null 2>&1; then
  echo "sha256sum is required. Install coreutils first."
  exit 1
fi

echo "[aur] Downloading .deb package from ${DEB_URL}"
elapsed=0
while true; do
  if curl -fsI "$DEB_URL" >/dev/null; then
    break
  fi
  if (( elapsed >= WAIT_SECONDS )); then
    echo "Release asset not available after ${WAIT_SECONDS}s. Verify the release is uploaded."
    exit 1
  fi
  echo "[aur] Waiting for release asset... (${elapsed}s)"
  sleep "$WAIT_INTERVAL"
  elapsed=$((elapsed + WAIT_INTERVAL))
done

if ! curl -fL -o "$DEB_PATH" "$DEB_URL"; then
  echo "Failed to download .deb package. Verify the release asset exists."
  exit 1
fi

file_size=$(stat -c %s "$DEB_PATH" 2>/dev/null || stat -f %z "$DEB_PATH")
if (( file_size < MIN_BYTES )); then
  echo "Downloaded .deb package is too small (${file_size} bytes)."
  exit 1
fi

current_pkgver=$(grep -E '^pkgver=' packaging/aur/PKGBUILD | head -n1 | cut -d= -f2 || true)
current_pkgrel=$(grep -E '^pkgrel=' packaging/aur/PKGBUILD | head -n1 | cut -d= -f2 || true)

if [[ "$current_pkgver" == "$VERSION" && -n "$current_pkgrel" ]]; then
  next_pkgrel=$((current_pkgrel + 1))
else
  next_pkgrel=1
fi

echo "[aur] Updating packaging/aur (pkgver=${VERSION}, pkgrel=${next_pkgrel})"

pnpm bump:packaging -- \
  --version "$VERSION" \
  --pkgrel "$next_pkgrel" \
  --deb "$DEB_PATH" \
  --skip-winget \
  --skip-scoop

if grep -qE '__VERSION__|__SHA256__|__SETUP_EXE__|__APPIMAGE_SHA256__' packaging/aur/PKGBUILD packaging/aur/.SRCINFO; then
  echo "AUR placeholders detected after bump. Aborting."
  exit 1
fi

if [[ -z "$AUR_DIR" ]]; then
  echo "[aur] AUR_DIR not set; packaging/aur updated in repo only."
  exit 0
fi

if [[ ! -d "$AUR_DIR" ]]; then
  echo "AUR_DIR does not exist: $AUR_DIR"
  exit 1
fi

echo "[aur] Syncing to $AUR_DIR"
rsync -a --delete --exclude='.git/' packaging/aur/ "$AUR_DIR/"

if [[ "$PUSH_AUR" != "1" ]]; then
  echo "[aur] PUSH_AUR=1 not set; skipping git commit/push."
  exit 0
fi

echo "[aur] Committing and pushing"
cd "$AUR_DIR"

branch=$(git rev-parse --abbrev-ref HEAD)
if [[ "$branch" != "master" ]]; then
  echo "[aur] AUR requires master branch. Renaming current branch to master."
  git branch -M master
fi

git add PKGBUILD .SRCINFO manverse.desktop manverse.png LICENSE
if ! git diff --cached --quiet; then
  git commit -m "Update to ${VERSION}-${next_pkgrel}"
  git push origin master
else
  echo "[aur] No changes to commit."
fi
