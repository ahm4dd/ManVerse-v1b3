#!/usr/bin/env bash
set -euo pipefail

CHECK_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --check)
      CHECK_ONLY=1
      ;;
    -h|--help)
      cat <<'EOF'
Usage: bash ./scripts/setup-desktop-deps.sh [options]

Checks or installs local build dependencies required to compile the ManVerse
Tauri v2 desktop app (NOT needed by end users installing .deb/.rpm/.exe/.dmg).

Options:
  --check     Read-only check; prints missing tools/libs and exits 1 if any are missing
  -h, --help  Show this help message
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (use --help for usage)"
      exit 1
      ;;
  esac
done

export PATH="$HOME/.cargo/bin:$HOME/.bun/bin:$PATH"

missing=0
report_ok() { printf '  [ok]      %s\n' "$1"; }
report_miss() { printf '  [missing] %s\n' "$1"; missing=1; }

run_privileged() {
  if [[ $EUID -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "sudo is required to install system packages. Re-run as root."
    exit 1
  fi
}

check_pkg_config() {
  local pkg=$1
  local label=${2:-$pkg}
  if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists "$pkg" 2>/dev/null; then
    report_ok "$label ($(pkg-config --modversion "$pkg" 2>/dev/null || echo 'found'))"
  else
    report_miss "$label (pkg-config: $pkg)"
  fi
}

check_cmd() {
  local cmd=$1
  local label=${2:-$cmd}
  if command -v "$cmd" >/dev/null 2>&1; then
    report_ok "$label ($("$cmd" --version 2>&1 | head -n1))"
  else
    report_miss "$label"
  fi
}

check_all() {
  echo "[setup:desktop] Checking local desktop build dependencies..."
  check_cmd node "Node.js"
  check_cmd pnpm "pnpm"
  check_cmd rustc "Rust (rustc)"
  check_cmd cargo "Cargo"
  check_cmd bun "Bun (sidecar compiler)"

  local os
  os=$(uname -s)
  if [[ "$os" == "Linux" ]]; then
    check_cmd pkg-config "pkg-config"
    check_pkg_config "webkit2gtk-4.1" "WebKitGTK 4.1 dev"
    check_pkg_config "dbus-1" "D-Bus dev (libdbus-1-dev)"
    check_pkg_config "openssl" "OpenSSL dev"
    check_pkg_config "librsvg-2.0" "librsvg dev"
    if pkg-config --exists ayatana-appindicator3-0.1 2>/dev/null || pkg-config --exists appindicator3-0.1 2>/dev/null; then
      report_ok "AppIndicator3 dev"
    else
      report_miss "AppIndicator3 dev (libayatana-appindicator3-dev)"
    fi
    if command -v rpmbuild >/dev/null 2>&1; then
      report_ok "rpmbuild (for .rpm bundling)"
    else
      echo "  [info]    rpmbuild not installed (optional; needed only for .rpm bundling)"
    fi
  elif [[ "$os" == "Darwin" ]]; then
    if xcode-select -p >/dev/null 2>&1; then
      report_ok "Xcode Command Line Tools"
    else
      report_miss "Xcode Command Line Tools (run: xcode-select --install)"
    fi
  else
    echo "  [info]    OS=$os (use Visual Studio Build Tools + WebView2 on Windows)"
  fi
}

if [[ "$CHECK_ONLY" -eq 1 ]]; then
  check_all
  if [[ "$missing" -ne 0 ]]; then
    echo ""
    echo "[setup:desktop] Missing dependencies found. Run 'pnpm setup:desktop' to install them."
    exit 1
  fi
  echo ""
  echo "[setup:desktop] All desktop build dependencies are ready."
  exit 0
fi

os=$(uname -s)
if [[ "$os" == "Linux" ]]; then
  if command -v apt-get >/dev/null 2>&1; then
    echo "[setup:desktop] Installing Debian/Ubuntu Tauri v2 build dependencies..."
    run_privileged apt-get update
    run_privileged apt-get install -y \
      libwebkit2gtk-4.1-dev \
      libdbus-1-dev \
      pkg-config \
      build-essential \
      curl \
      wget \
      file \
      libxdo-dev \
      libssl-dev \
      libayatana-appindicator3-dev \
      librsvg2-dev \
      rpm \
      patchelf
  elif command -v dnf >/dev/null 2>&1; then
    echo "[setup:desktop] Installing Fedora/RHEL Tauri v2 build dependencies..."
    run_privileged dnf install -y \
      webkit2gtk4.1-devel \
      dbus-devel \
      pkgconf-pkg-config \
      openssl-devel \
      curl \
      wget \
      file \
      libappindicator-gtk3-devel \
      librsvg2-devel \
      rpm-build \
      patchelf \
      @development-tools
  elif command -v pacman >/dev/null 2>&1; then
    echo "[setup:desktop] Installing Arch Linux Tauri v2 build dependencies..."
    run_privileged pacman -S --needed \
      webkit2gtk-4.1 \
      dbus \
      pkgconf \
      base-devel \
      curl \
      wget \
      file \
      openssl \
      appmenu-gtk-module \
      libappindicator-gtk3 \
      librsvg \
      patchelf
  else
    echo "[setup:desktop] Unsupported Linux package manager. Install WebKitGTK 4.1, dbus, pkg-config, OpenSSL, AppIndicator3, and librsvg dev packages manually."
    exit 1
  fi
elif [[ "$os" == "Darwin" ]]; then
  if ! xcode-select -p >/dev/null 2>&1; then
    echo "[setup:desktop] Installing Xcode Command Line Tools..."
    xcode-select --install || true
  fi
fi

if ! command -v rustc >/dev/null 2>&1 || ! command -v cargo >/dev/null 2>&1; then
  echo "[setup:desktop] Installing Rust toolchain via rustup..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  export PATH="$HOME/.cargo/bin:$PATH"
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "[setup:desktop] Installing Bun (sidecar compiler)..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

echo ""
check_all
if [[ "$missing" -ne 0 ]]; then
  exit 1
fi
echo ""
echo "[setup:desktop] Ready! You can now run 'pnpm dev:desktop' or 'pnpm build:desktop'."
