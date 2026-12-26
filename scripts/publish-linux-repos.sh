#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DIST_DIR=${DIST_DIR:-"$ROOT_DIR/src-tauri/target/release/bundle"}
OUT_DIR=${OUT_DIR:-"$ROOT_DIR/repo"}
BASE_URL=${REPO_BASE_URL:-"https://ahm4dd.github.io/ManVerse-v1b3"}
ALLOW_UNSIGNED=${ALLOW_UNSIGNED:-0}
DEB_REPO="$OUT_DIR/deb"
RPM_REPO="$OUT_DIR/rpm"

mkdir -p "$DEB_REPO/pool/main" "$DEB_REPO/dists/stable/main/binary-amd64" "$RPM_REPO"

log() {
  printf '[publish] %s\n' "$1"
}

gpg_cmd() {
  if [[ -n "${GPG_PASSPHRASE:-}" ]]; then
    gpg --batch --yes --pinentry-mode loopback --passphrase "$GPG_PASSPHRASE" "$@"
  else
    gpg --batch --yes "$@"
  fi
}

sign_release() {
  local release_file=$1
  local release_dir=$2

  gpg_cmd --local-user "$GPG_KEY_ID" --detach-sign --armor \
    -o "$release_dir/Release.gpg" "$release_file"
  gpg_cmd --local-user "$GPG_KEY_ID" --clearsign \
    -o "$release_dir/InRelease" "$release_file"
}

sign_repomd() {
  local repomd=$1

  gpg_cmd --local-user "$GPG_KEY_ID" --detach-sign --armor \
    -o "${repomd}.asc" "$repomd"
}

export_public_key() {
  gpg_cmd --armor --export "$GPG_KEY_ID" > "$OUT_DIR/public.key"
}

mapfile -t deb_files < <(find "$DIST_DIR" -type f -name '*.deb' 2>/dev/null | sort || true)
mapfile -t rpm_files < <(find "$DIST_DIR" -type f -name '*.rpm' 2>/dev/null | sort || true)

has_signing_key=0
if [[ -n "${GPG_KEY_ID:-}" ]]; then
  has_signing_key=1
fi

if [[ ${#deb_files[@]} -gt 0 || ${#rpm_files[@]} -gt 0 ]]; then
  if [[ "$has_signing_key" -eq 0 && "$ALLOW_UNSIGNED" != "1" ]]; then
    log "GPG_KEY_ID is required for signing. Set GPG_KEY_ID or ALLOW_UNSIGNED=1."
    exit 1
  fi
fi

if [[ ${#deb_files[@]} -gt 0 ]]; then
  log "Publishing ${#deb_files[@]} deb package(s)."
  cp -f "${deb_files[@]}" "$DEB_REPO/pool/main/"
  # Run from inside $DEB_REPO so Filename: entries are relative to pool/main/.
  (cd "$DEB_REPO" && dpkg-scanpackages --arch amd64 pool/main /dev/null) \
    > "$DEB_REPO/dists/stable/main/binary-amd64/Packages"
  gzip -9 -c "$DEB_REPO/dists/stable/main/binary-amd64/Packages" \
    > "$DEB_REPO/dists/stable/main/binary-amd64/Packages.gz"

  release_tmp=$(mktemp)
  apt-ftparchive release "$DEB_REPO/dists/stable" > "$release_tmp"
  {
    echo "Origin: ManVerse"
    echo "Label: ManVerse"
    echo "Suite: stable"
    echo "Codename: stable"
    echo "Architectures: amd64"
    echo "Components: main"
    echo "Description: ManVerse apt repository"
    grep -vE '^(Origin|Label|Suite|Codename|Architectures|Components|Description):' "$release_tmp"
  } > "$DEB_REPO/dists/stable/Release"
  rm -f "$release_tmp"
  if [[ "$has_signing_key" -eq 1 ]]; then
    sign_release "$DEB_REPO/dists/stable/Release" "$DEB_REPO/dists/stable"
  else
    log "ALLOW_UNSIGNED=1: skipping APT Release signing."
  fi
else
  log "No deb packages found in $DIST_DIR."
fi

if [[ ${#rpm_files[@]} -gt 0 ]]; then
  log "Publishing ${#rpm_files[@]} rpm package(s)."
  cp -f "${rpm_files[@]}" "$RPM_REPO/"
  createrepo_c --update "$RPM_REPO"
  if [[ "$has_signing_key" -eq 1 ]]; then
    sign_repomd "$RPM_REPO/repodata/repomd.xml"
  else
    log "ALLOW_UNSIGNED=1: skipping RPM repomd.xml signing."
  fi
else
  log "No rpm packages found in $DIST_DIR."
fi

if [[ "$has_signing_key" -eq 1 ]]; then
  export_public_key
else
  log "GPG_KEY_ID is not set; skipping public key export."
fi

if [[ -f "$ROOT_DIR/packaging/install/install.sh" ]]; then
  cp "$ROOT_DIR/packaging/install/install.sh" "$OUT_DIR/install.sh"
  chmod +x "$OUT_DIR/install.sh"
fi

repo_gpgcheck=0
if [[ "$has_signing_key" -eq 1 ]]; then
  repo_gpgcheck=1
fi

# Individual RPMs are not rpmsign'd; repo metadata is verified via repomd.xml.asc.
cat > "$OUT_DIR/manverse.repo" <<EOF
[manverse]
name=ManVerse
baseurl=${BASE_URL}/rpm
enabled=1
gpgcheck=0
repo_gpgcheck=${repo_gpgcheck}
gpgkey=${BASE_URL}/public.key
metadata_expire=1h
EOF

log "Repo output: $OUT_DIR"
