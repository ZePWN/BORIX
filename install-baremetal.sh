#!/bin/sh
# ==============================================================================
# BORIX — Bare-Metal Installer & Updater (Alpine Linux OpenRC & Debian systemd)
# ==============================================================================
# Designed for low-RAM ARMv7/ARM64/AMD64 Linux boards (including 256 MB RAM
# Allwinner H3 / Orange Pi / NanoPi / Raspberry Pi devices running Alpine Linux
# or Debian/Ubuntu). Zero Docker daemon, zero on-device compilation, zero
# `npm install` on the target device.
#
# Usage:
#   curl -fsSL https://github.com/ZePWN/BORIX/releases/latest/download/install-baremetal.sh | sh
#   wget -qO- https://github.com/ZePWN/BORIX/releases/latest/download/install-baremetal.sh | sh
#
# Updating an existing bare-metal installation:
#   /opt/borix/update.sh          (default when installed as root)
#   ~/borix/update.sh             (default when installed as a regular user)
#
# Optional flags:
#   --update              Update existing install (keeps .env, data & audio mode)
#   --force               Re-download and reinstall even if already on target tag
#   --tag v1.0.0          Install or update to a specific release tag (default: latest)
#   --dir /path/to/borix  Install directory (default: /opt/borix as root, ~/borix as user)
#   --data-dir /path      Persistent data dir (default: /var/lib/borix as root, ~/.borix-data as user)
#   --user NAME           Linux user to run BORIX as (default: borix when root, current user otherwise)
#   --with-pulse          Install PulseAudio (Alpine) / PipeWire (Debian) for Real FFT EQ Meter
#   --alsa-only           Skip sound server (lowest RAM, direct ALSA, simulated EQ meter)
#   --port 3000           HTTP port (default: 3000)
#   --non-interactive     Use defaults without prompting
# ==============================================================================

set -eu

GITHUB_REPO="ZePWN/BORIX"
DEFAULT_RELEASE_TAG="${BORIX_RELEASE_TAG:-latest}"
BUNDLE_ASSET="borix-baremetal.tar.gz"
SCRIPT_ASSET="install-baremetal.sh"

UPDATE_MODE="false"
FORCE_UPDATE="false"
NON_INTERACTIVE="false"
AUDIO_MODE=""
CLI_TAG=""
CLI_DIR=""
CLI_DATA_DIR=""
CLI_USER=""
CLI_PORT=""

# ------------------------------------------------------------------------------
# Terminal Colors & Logging (POSIX sh safe)
# ------------------------------------------------------------------------------
if [ -t 1 ]; then
  C_RESET="$(printf '\033[0m')"
  C_BOLD="$(printf '\033[1m')"
  C_DIM="$(printf '\033[2m')"
  C_AMBER="$(printf '\033[33m')"
  C_GREEN="$(printf '\033[32m')"
  C_RED="$(printf '\033[31m')"
  C_CYAN="$(printf '\033[36m')"
else
  C_RESET=""
  C_BOLD=""
  C_DIM=""
  C_AMBER=""
  C_GREEN=""
  C_RED=""
  C_CYAN=""
fi

info()    { printf '%s[BORIX]%s %s\n' "$C_CYAN" "$C_RESET" "$*"; }
success() { printf '%s[  OK ]%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn()    { printf '%s[WARN ]%s %s\n' "$C_AMBER" "$C_RESET" "$*"; }
err()     { printf '%s[ERROR]%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; }
section() { printf '\n%s%s==> %s%s\n' "$C_BOLD" "$C_AMBER" "$*" "$C_RESET"; }

# ------------------------------------------------------------------------------
# Argument Parsing
# ------------------------------------------------------------------------------
while [ $# -gt 0 ]; do
  case "$1" in
    --update)
      UPDATE_MODE="true"
      shift
      ;;
    --force)
      FORCE_UPDATE="true"
      shift
      ;;
    --non-interactive|-y)
      NON_INTERACTIVE="true"
      shift
      ;;
    --with-pulse|--with-eq)
      AUDIO_MODE="sound_server"
      shift
      ;;
    --alsa-only)
      AUDIO_MODE="alsa_only"
      shift
      ;;
    --tag)
      CLI_TAG="${2:-}"
      shift 2
      ;;
    --dir)
      CLI_DIR="${2:-}"
      shift 2
      ;;
    --data-dir)
      CLI_DATA_DIR="${2:-}"
      shift 2
      ;;
    --user)
      CLI_USER="${2:-}"
      shift 2
      ;;
    --port)
      CLI_PORT="${2:-}"
      shift 2
      ;;
    -h|--help)
      sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      err "Unknown argument: $1 (use --help for usage)"
      exit 1
      ;;
  esac
done

# ------------------------------------------------------------------------------
# Privilege Escalation Helper (supports root, doas on Alpine, sudo on Debian/Alpine)
# ------------------------------------------------------------------------------
SUDO_CMD=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v doas >/dev/null 2>&1; then
    SUDO_CMD="doas"
  elif command -v sudo >/dev/null 2>&1; then
    SUDO_CMD="sudo"
  else
    err "This script needs root privileges (run as root, or install doas/sudo)."
    exit 1
  fi
fi

run_root() {
  if [ -n "$SUDO_CMD" ]; then
    "$SUDO_CMD" "$@"
  else
    "$@"
  fi
}

# ------------------------------------------------------------------------------
# Interactive Input Helpers (work even via `curl ... | sh`)
# ------------------------------------------------------------------------------
TTY_IN="/dev/tty"
HAS_TTY="false"
if [ "$NON_INTERACTIVE" != "true" ] && [ -r "$TTY_IN" ] && [ -w "$TTY_IN" ]; then
  HAS_TTY="true"
fi

prompt_text() {
  _label="$1"
  _default="${2:-}"
  _reply=""

  if [ "$HAS_TTY" != "true" ]; then
    printf '%s' "$_default"
    return
  fi

  if [ -n "$_default" ]; then
    printf '%s%s%s [%s%s%s]: ' "$C_BOLD" "$_label" "$C_RESET" "$C_CYAN" "$_default" "$C_RESET" >"$TTY_IN"
  else
    printf '%s%s%s: ' "$C_BOLD" "$_label" "$C_RESET" >"$TTY_IN"
  fi

  IFS= read -r _reply <"$TTY_IN" || _reply=""
  if [ -z "$_reply" ]; then
    printf '%s' "$_default"
  else
    printf '%s' "$_reply"
  fi
}

prompt_yes_no() {
  _label="$1"
  _default="${2:-y}"
  _reply=""

  if [ "$HAS_TTY" != "true" ]; then
    [ "$_default" = "y" ]
    return
  fi

  if [ "$_default" = "y" ]; then
    printf '%s%s%s [Y/n]: ' "$C_BOLD" "$_label" "$C_RESET" >"$TTY_IN"
  else
    printf '%s%s%s [y/N]: ' "$C_BOLD" "$_label" "$C_RESET" >"$TTY_IN"
  fi

  IFS= read -r _reply <"$TTY_IN" || _reply=""
  case "$_reply" in
    y|Y|yes|YES) return 0 ;;
    n|N|no|NO)   return 1 ;;
    "")          [ "$_default" = "y" ]; return ;;
    *)           [ "$_default" = "y" ]; return ;;
  esac
}

# ------------------------------------------------------------------------------
# Platform, Architecture, OS, Init System & RAM Detection
# ------------------------------------------------------------------------------
ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  armv7l|armv7*|armhf) ARCH_LABEL="armv7" ;;
  aarch64|arm64)       ARCH_LABEL="arm64" ;;
  x86_64|amd64)        ARCH_LABEL="amd64" ;;
  *)                   ARCH_LABEL="$ARCH_RAW" ;;
esac

OS_FAMILY="unknown"
if [ -f /etc/alpine-release ]; then
  OS_FAMILY="alpine"
elif [ -f /etc/debian_version ] || command -v apt-get >/dev/null 2>&1; then
  OS_FAMILY="debian"
elif command -v apk >/dev/null 2>&1; then
  OS_FAMILY="alpine"
fi

INIT_SYSTEM="none"
if command -v rc-service >/dev/null 2>&1 && [ -d /etc/init.d ]; then
  INIT_SYSTEM="openrc"
elif command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  INIT_SYSTEM="systemd"
fi

TOTAL_RAM_MB=512
if [ -r /proc/meminfo ]; then
  _kb="$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo 2>/dev/null || echo 524288)"
  if [ -n "$_kb" ] && [ "$_kb" -gt 0 ] 2>/dev/null; then
    TOTAL_RAM_MB=$((_kb / 1024))
  fi
fi

# Tune V8 heap ceiling to fit comfortably inside available RAM
if [ "$TOTAL_RAM_MB" -le 320 ]; then
  NODE_MAX_HEAP_MB=96
elif [ "$TOTAL_RAM_MB" -le 640 ]; then
  NODE_MAX_HEAP_MB=160
else
  NODE_MAX_HEAP_MB=256
fi

# ------------------------------------------------------------------------------
# Target User & Path Resolution
# ------------------------------------------------------------------------------
if [ -n "$CLI_USER" ]; then
  TARGET_USER="$CLI_USER"
elif [ "$(id -u)" -eq 0 ]; then
  if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
    TARGET_USER="$SUDO_USER"
  elif [ -n "${DOAS_USER:-}" ] && [ "${DOAS_USER}" != "root" ]; then
    TARGET_USER="$DOAS_USER"
  else
    TARGET_USER="borix"
  fi
else
  TARGET_USER="$(id -un)"
fi

if [ "$(id -u)" -eq 0 ] && [ "$TARGET_USER" = "borix" ]; then
  DEFAULT_INSTALL_DIR="/opt/borix"
  DEFAULT_DATA_DIR="/var/lib/borix"
else
  _user_home="$(awk -F: -v u="$TARGET_USER" '$1 == u {print $6; exit}' /etc/passwd 2>/dev/null || true)"
  if [ -n "$_user_home" ]; then
    DEFAULT_INSTALL_DIR="${_user_home}/borix"
    DEFAULT_DATA_DIR="${_user_home}/.borix-data"
  else
    DEFAULT_INSTALL_DIR="/opt/borix"
    DEFAULT_DATA_DIR="/var/lib/borix"
  fi
fi

INSTALL_DIR="${CLI_DIR:-$DEFAULT_INSTALL_DIR}"
DATA_DIR="${CLI_DATA_DIR:-$DEFAULT_DATA_DIR}"
RELEASE_TAG="${CLI_TAG:-$DEFAULT_RELEASE_TAG}"
META_FILE="${INSTALL_DIR}/.borix-baremetal.conf"

# Load saved metadata in update mode so audio mode, data dir, and user stay consistent
if [ -f "$META_FILE" ]; then
  # shellcheck disable=SC1090
  . "$META_FILE"
  [ -n "$CLI_DATA_DIR" ] && DATA_DIR="$CLI_DATA_DIR"
  [ -n "$CLI_USER" ] && TARGET_USER="$CLI_USER"
  if [ -n "${SAVED_AUDIO_MODE:-}" ] && [ -z "$AUDIO_MODE" ]; then
    AUDIO_MODE="$SAVED_AUDIO_MODE"
  fi
fi

# ------------------------------------------------------------------------------
# HTTP Fetch Helper (supports curl or wget)
# ------------------------------------------------------------------------------
fetch_to_stdout() {
  _url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$_url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$_url"
  else
    return 1
  fi
}

fetch_to_file() {
  _url="$1"
  _dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 2 -o "$_dest" "$_url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$_dest" "$_url"
  else
    return 1
  fi
}

generate_secret_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif [ -r /dev/urandom ]; then
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
    printf '\n'
  else
    printf 'borix-%s-%s\n' "$(date +%s)" "$$"
  fi
}

read_env_value() {
  _file="$1"
  _key="$2"
  if [ -f "$_file" ]; then
    awk -F= -v k="$_key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$_file"
  fi
}

# ------------------------------------------------------------------------------
# Banner & Summary
# ------------------------------------------------------------------------------
section "BORIX Bare-Metal Installer"
info "Detected OS: ${OS_FAMILY} | Init: ${INIT_SYSTEM} | Arch: ${ARCH_LABEL} (${ARCH_RAW}) | RAM: ${TOTAL_RAM_MB} MB"
info "V8 heap limit tuned to ${NODE_MAX_HEAP_MB} MB (no Docker, no tsx, no on-device build)"
info "Service user: ${TARGET_USER} | Install dir: ${INSTALL_DIR} | Data dir: ${DATA_DIR}"

if [ "$OS_FAMILY" = "unknown" ]; then
  warn "Unrecognized Linux distribution — package auto-install will be skipped."
  warn "Please ensure nodejs (>=20), mpv, alsa-utils, and curl/wget are installed."
fi

# ------------------------------------------------------------------------------
# Step 1: Audio Mode Choice (Real FFT EQ Meter vs Ultra-Low-RAM Direct ALSA)
# ------------------------------------------------------------------------------
if [ -z "$AUDIO_MODE" ]; then
  if [ "$UPDATE_MODE" = "true" ]; then
    AUDIO_MODE="sound_server"
  else
    section "Audio Output & Live EQ Meter"
    if [ "$OS_FAMILY" = "alpine" ]; then
      info "Real 7-band FFT EQ Meter requires a lightweight PulseAudio daemon (~10-15 MB RAM)."
      info "Direct ALSA mode skips PulseAudio for minimum RAM and uses the smooth simulated VFD meter."
      if prompt_yes_no "Install lightweight PulseAudio for Real FFT EQ Meter?" "y"; then
        AUDIO_MODE="sound_server"
      else
        AUDIO_MODE="alsa_only"
      fi
    else
      info "Real 7-band FFT EQ Meter uses PipeWire + parec (~15-25 MB RAM)."
      if prompt_yes_no "Install PipeWire for Real FFT EQ Meter?" "y"; then
        AUDIO_MODE="sound_server"
      else
        AUDIO_MODE="alsa_only"
      fi
    fi
  fi
fi

# ------------------------------------------------------------------------------
# Step 2: Ensure Alpine Community Repo & Install System Runtime Packages
# ------------------------------------------------------------------------------
install_alpine_packages() {
  section "Installing Alpine Linux packages via apk"

  # Ensure community repository is enabled (mpv lives in Alpine community)
  if [ -f /etc/apk/repositories ] && ! grep -Eq '^[[:space:]]*[^#].*/community([[:space:]]|$)' /etc/apk/repositories; then
    if grep -Eq '^#.*\/community([[:space:]]|$)' /etc/apk/repositories; then
      info "Enabling Alpine community repository (required for mpv)..."
      run_root sed -i 's|^#[[:space:]]*\(.*\/community\)|\1|' /etc/apk/repositories
    fi
  fi

  PKGS="nodejs mpv alsa-utils curl ca-certificates openssl tar gzip"
  if [ "$AUDIO_MODE" = "sound_server" ]; then
    PKGS="${PKGS} pulseaudio pulseaudio-utils"
  fi

  # shellcheck disable=SC2086
  run_root apk add --no-cache $PKGS
  success "Alpine runtime packages installed."
}

install_debian_packages() {
  section "Installing Debian/Ubuntu packages via apt"
  run_root apt-get update -qq

  PKGS="mpv alsa-utils curl ca-certificates openssl tar gzip"
  if [ "$AUDIO_MODE" = "sound_server" ]; then
    PKGS="${PKGS} pipewire pipewire-pulse pipewire-alsa wireplumber pulseaudio-utils"
  fi
  if ! command -v node >/dev/null 2>&1; then
    PKGS="${PKGS} nodejs"
  fi

  # shellcheck disable=SC2086
  run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $PKGS
  success "Debian/Ubuntu runtime packages installed."
}

if [ "$UPDATE_MODE" != "true" ] || ! command -v node >/dev/null 2>&1 || ! command -v mpv >/dev/null 2>&1; then
  case "$OS_FAMILY" in
    alpine) install_alpine_packages ;;
    debian) install_debian_packages ;;
  esac
fi

if ! command -v node >/dev/null 2>&1; then
  err "Node.js is not installed. Please install Node.js 20+ and re-run."
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 20 ]; then
  warn "Detected Node.js v$(node -v). BORIX recommends Node.js 20 or newer (22 LTS preferred)."
fi

# ------------------------------------------------------------------------------
# Step 3: Ensure Dedicated Service User & Audio Group Membership
# ------------------------------------------------------------------------------
section "Preparing service user & directories"

if ! id "$TARGET_USER" >/dev/null 2>&1; then
  info "Creating system user '${TARGET_USER}'..."
  if [ "$OS_FAMILY" = "alpine" ]; then
    run_root adduser -D -H -s /sbin/nologin -G audio "$TARGET_USER" 2>/dev/null || \
      run_root adduser -D -H -s /sbin/nologin "$TARGET_USER"
  else
    run_root useradd --system --no-create-home --shell /usr/sbin/nologin "$TARGET_USER"
  fi
fi

# Ensure audio group membership for /dev/snd access
if grep -q '^audio:' /etc/group 2>/dev/null; then
  if [ "$OS_FAMILY" = "alpine" ]; then
    run_root addgroup "$TARGET_USER" audio >/dev/null 2>&1 || true
  else
    run_root usermod -aG audio "$TARGET_USER" >/dev/null 2>&1 || true
  fi
fi

TARGET_GROUP="$(id -gn "$TARGET_USER")"
run_root mkdir -p "$INSTALL_DIR" "$DATA_DIR"
run_root chown -R "${TARGET_USER}:${TARGET_GROUP}" "$INSTALL_DIR" "$DATA_DIR"
success "Directories ready (${INSTALL_DIR}, ${DATA_DIR})."

# ------------------------------------------------------------------------------
# Step 4: Resolve Release Tag & Download Precompiled Bare-Metal Bundle
# ------------------------------------------------------------------------------
section "Downloading precompiled BORIX bare-metal bundle"

RESOLVED_TAG="$RELEASE_TAG"
if [ "$RELEASE_TAG" = "latest" ]; then
  API_JSON="$(fetch_to_stdout "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" 2>/dev/null || true)"
  if [ -n "$API_JSON" ]; then
    PARSED_TAG="$(printf '%s\n' "$API_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
    if [ -n "$PARSED_TAG" ]; then
      RESOLVED_TAG="$PARSED_TAG"
    fi
  fi
fi

CURRENT_VERSION=""
if [ -f "${INSTALL_DIR}/VERSION" ]; then
  CURRENT_VERSION="$(tr -d ' \r\n' < "${INSTALL_DIR}/VERSION")"
fi

if [ "$UPDATE_MODE" = "true" ] && [ "$FORCE_UPDATE" != "true" ] && [ -n "$CURRENT_VERSION" ] && [ "$RESOLVED_TAG" != "latest" ] && [ "$CURRENT_VERSION" = "$RESOLVED_TAG" ]; then
  success "BORIX is already up to date (${CURRENT_VERSION}). Use --force to reinstall."
  exit 0
fi

if [ "$RESOLVED_TAG" = "latest" ]; then
  BASE_URL="https://github.com/${GITHUB_REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${GITHUB_REPO}/releases/download/${RESOLVED_TAG}"
fi

TMP_WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_WORK"
}
trap cleanup EXIT INT TERM

BUNDLE_FILE="${TMP_WORK}/${BUNDLE_ASSET}"
SUMS_FILE="${TMP_WORK}/SHA256SUMS.txt"

info "Fetching ${BASE_URL}/${BUNDLE_ASSET}..."
if ! fetch_to_file "${BASE_URL}/${BUNDLE_ASSET}" "$BUNDLE_FILE"; then
  err "Could not download ${BUNDLE_ASSET} from ${BASE_URL}."
  err "Verify that a GitHub Release with ${BUNDLE_ASSET} has been published."
  exit 1
fi

if fetch_to_file "${BASE_URL}/SHA256SUMS.txt" "$SUMS_FILE" 2>/dev/null; then
  EXPECTED_SHA="$(awk -v f="$BUNDLE_ASSET" '$2 == f || $2 == ("*" f) { print $1; exit }' "$SUMS_FILE")"
  if [ -n "$EXPECTED_SHA" ] && command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_SHA="$(sha256sum "$BUNDLE_FILE" | awk '{print $1}')"
    if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
      err "SHA-256 checksum mismatch for ${BUNDLE_ASSET}!"
      err "Expected: ${EXPECTED_SHA}"
      err "Actual:   ${ACTUAL_SHA}"
      exit 1
    fi
    success "SHA-256 checksum verified."
  fi
fi

# Extract and verify bundle contents before stopping the running service
EXTRACT_DIR="${TMP_WORK}/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$BUNDLE_FILE" -C "$EXTRACT_DIR"

BUNDLE_ROOT="${EXTRACT_DIR}/borix-baremetal"
if [ ! -f "${BUNDLE_ROOT}/server.mjs" ] || [ ! -d "${BUNDLE_ROOT}/dist" ]; then
  err "Downloaded archive is missing server.mjs or dist/."
  exit 1
fi

# Stop existing service cleanly before replacing files
if [ "$INIT_SYSTEM" = "openrc" ] && [ -x /etc/init.d/borix ]; then
  run_root rc-service borix stop >/dev/null 2>&1 || true
elif [ "$INIT_SYSTEM" = "systemd" ]; then
  run_root systemctl stop borix >/dev/null 2>&1 || true
fi

# Replace application runtime files while preserving .env and persistent data
run_root rm -rf "${INSTALL_DIR}/dist" "${INSTALL_DIR}/node_modules" "${INSTALL_DIR}/scripts" "${INSTALL_DIR}/server.mjs"
run_root cp "${BUNDLE_ROOT}/server.mjs" "${INSTALL_DIR}/server.mjs"
run_root cp "${BUNDLE_ROOT}/package.json" "${INSTALL_DIR}/package.json"
run_root cp -R "${BUNDLE_ROOT}/dist" "${INSTALL_DIR}/dist"
run_root cp -R "${BUNDLE_ROOT}/node_modules" "${INSTALL_DIR}/node_modules"
if [ -d "${BUNDLE_ROOT}/scripts" ]; then
  run_root cp -R "${BUNDLE_ROOT}/scripts" "${INSTALL_DIR}/scripts"
fi
if [ -f "${BUNDLE_ROOT}/VERSION" ]; then
  run_root cp "${BUNDLE_ROOT}/VERSION" "${INSTALL_DIR}/VERSION"
else
  printf '%s\n' "$RESOLVED_TAG" | run_root tee "${INSTALL_DIR}/VERSION" >/dev/null
fi

NEW_VERSION="$(tr -d ' \r\n' < "${INSTALL_DIR}/VERSION")"
success "Installed BORIX bare-metal bundle (${NEW_VERSION})."

# ------------------------------------------------------------------------------
# Step 5: Configure .env (Preserved on Updates)
# ------------------------------------------------------------------------------
ENV_FILE="${INSTALL_DIR}/.env"
if [ ! -f "$ENV_FILE" ]; then
  section "Creating BORIX configuration (.env)"
  DEFAULT_PORT="${CLI_PORT:-3000}"
  if [ "$UPDATE_MODE" != "true" ] && [ -z "$CLI_PORT" ]; then
    BORIX_PORT="$(prompt_text "HTTP port for BORIX" "$DEFAULT_PORT")"
  else
    BORIX_PORT="$DEFAULT_PORT"
  fi
  DEVICE_NAME="$(prompt_text "Receiver display name" "BORIX")"

  AUTH_KEY="$(generate_secret_hex)"
  INTERNAL_TOKEN="$(generate_secret_hex)"

  ENV_TMP="${TMP_WORK}/.env"
  cat > "$ENV_TMP" <<EOF
NODE_ENV=production
PORT=${BORIX_PORT}
BORIX_DATA_DIR=${DATA_DIR}
BORIX_DEVICE_NAME=${DEVICE_NAME}
BORIX_AUTH_ENCRYPTION_KEY=${AUTH_KEY}
BORIX_INTERNAL_TOKEN=${INTERNAL_TOKEN}
NODE_OPTIONS=--max-old-space-size=${NODE_MAX_HEAP_MB}
EOF

  if [ "$OS_FAMILY" = "alpine" ] && [ "$AUDIO_MODE" = "sound_server" ]; then
    cat >> "$ENV_TMP" <<EOF
XDG_RUNTIME_DIR=/run/borix-audio
PULSE_SERVER=unix:/run/borix-audio/pulse/native
EOF
  elif [ "$OS_FAMILY" = "debian" ] && [ "$AUDIO_MODE" = "sound_server" ]; then
    _uid="$(id -u "$TARGET_USER")"
    cat >> "$ENV_TMP" <<EOF
XDG_RUNTIME_DIR=/run/user/${_uid}
PULSE_SERVER=unix:/run/user/${_uid}/pulse/native
EOF
  fi

  run_root cp "$ENV_TMP" "$ENV_FILE"
  run_root chmod 600 "$ENV_FILE"
  success "Created ${ENV_FILE}."
else
  BORIX_PORT="$(read_env_value "$ENV_FILE" "PORT")"
  [ -z "$BORIX_PORT" ] && BORIX_PORT="3000"
  success "Preserved existing ${ENV_FILE}."
fi

# Save bare-metal installer metadata for seamless future updates
META_TMP="${TMP_WORK}/meta.conf"
cat > "$META_TMP" <<EOF
SAVED_AUDIO_MODE="${AUDIO_MODE}"
DATA_DIR="${DATA_DIR}"
TARGET_USER="${TARGET_USER}"
EOF
run_root cp "$META_TMP" "$META_FILE"

# ------------------------------------------------------------------------------
# Step 6: Generate update.sh Helper Inside Install Directory
# ------------------------------------------------------------------------------
UPDATE_HELPER_TMP="${TMP_WORK}/update.sh"
cat > "$UPDATE_HELPER_TMP" <<EOF
#!/bin/sh
# BORIX Bare-Metal Updater
set -eu
INSTALL_DIR="${INSTALL_DIR}"
DATA_DIR="${DATA_DIR}"
TARGET_USER="${TARGET_USER}"
GITHUB_REPO="${GITHUB_REPO}"
TMP_SCRIPT="\$(mktemp)"
cleanup() { rm -f "\$TMP_SCRIPT"; }
trap cleanup EXIT INT TERM

URL="https://github.com/\${GITHUB_REPO}/releases/latest/download/${SCRIPT_ASSET}"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "\$URL" -o "\$TMP_SCRIPT"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "\$TMP_SCRIPT" "\$URL"
else
  echo "[ERROR] Neither curl nor wget is available." >&2
  exit 1
fi
chmod +x "\$TMP_SCRIPT"
exec sh "\$TMP_SCRIPT" --update --dir "\$INSTALL_DIR" --data-dir "\$DATA_DIR" --user "\$TARGET_USER" "\$@"
EOF
run_root cp "$UPDATE_HELPER_TMP" "${INSTALL_DIR}/update.sh"
run_root chmod +x "${INSTALL_DIR}/update.sh"

run_root chown -R "${TARGET_USER}:${TARGET_GROUP}" "$INSTALL_DIR" "$DATA_DIR"

# ------------------------------------------------------------------------------
# Step 7: Configure Init Service (OpenRC on Alpine Linux / systemd on Debian)
# ------------------------------------------------------------------------------
NODE_BIN="$(command -v node || echo /usr/bin/node)"
PA_BIN="$(command -v pulseaudio || echo /usr/bin/pulseaudio)"

setup_openrc_services() {
  section "Configuring OpenRC services (Alpine Linux)"

  # Lightweight headless PulseAudio service when Real FFT EQ Meter is enabled
  if [ "$AUDIO_MODE" = "sound_server" ]; then
    PA_SVC_TMP="${TMP_WORK}/borix-audio"
    cat > "$PA_SVC_TMP" <<EOF
#!/sbin/openrc-run

name="borix-audio"
description="BORIX headless PulseAudio sound server (for Real FFT EQ Meter)"
command="${PA_BIN}"
command_args="--daemonize=no --exit-idle-time=-1 --disallow-exit --log-target=syslog"
command_user="${TARGET_USER}:${TARGET_GROUP}"
command_background="yes"
pidfile="/run/\${RC_SVCNAME}.pid"

depend() {
  need localmount
  after alsa
}

start_pre() {
  mkdir -p /run/borix-audio
  chown ${TARGET_USER}:${TARGET_GROUP} /run/borix-audio
  chmod 0700 /run/borix-audio
  export HOME="${DATA_DIR}"
  export XDG_RUNTIME_DIR="/run/borix-audio"
}

start_post() {
  _w=0
  while [ "\$_w" -lt 20 ] && [ ! -S /run/borix-audio/pulse/native ]; do
    sleep 0.25 2>/dev/null || sleep 1
    _w=\$((_w + 1))
  done
  return 0
}
EOF
    run_root cp "$PA_SVC_TMP" /etc/init.d/borix-audio
    run_root chmod +x /etc/init.d/borix-audio
    run_root rc-update add borix-audio default >/dev/null 2>&1 || true
    run_root rc-service borix-audio restart >/dev/null 2>&1 || run_root rc-service borix-audio start
    success "OpenRC service 'borix-audio' (PulseAudio) enabled and started."
  fi

  # Main BORIX OpenRC service
  BORIX_SVC_TMP="${TMP_WORK}/borix"
  cat > "$BORIX_SVC_TMP" <<EOF
#!/sbin/openrc-run

name="borix"
description="BORIX Network Audio Receiver"
directory="${INSTALL_DIR}"
command="${NODE_BIN}"
command_args="--max-old-space-size=${NODE_MAX_HEAP_MB} ${INSTALL_DIR}/server.mjs"
command_user="${TARGET_USER}:${TARGET_GROUP}"
command_background="yes"
pidfile="/run/\${RC_SVCNAME}.pid"
output_log="/var/log/borix.log"
error_log="/var/log/borix.log"

depend() {
  need net localmount
$([ "$AUDIO_MODE" = "sound_server" ] && printf '  need borix-audio\n')
}

start_pre() {
  touch /var/log/borix.log
  chown ${TARGET_USER}:${TARGET_GROUP} /var/log/borix.log
  export NODE_ENV="production"
  export HOME="${DATA_DIR}"
  if [ -f "${INSTALL_DIR}/.env" ]; then
    set -a
    . "${INSTALL_DIR}/.env"
    set +a
  fi
}
EOF
  run_root cp "$BORIX_SVC_TMP" /etc/init.d/borix
  run_root chmod +x /etc/init.d/borix
  run_root rc-update add borix default >/dev/null 2>&1 || true
  run_root rc-service borix start
  success "OpenRC service 'borix' enabled and started."
}

setup_systemd_service() {
  section "Configuring systemd service (Debian/Ubuntu)"

  if [ "$AUDIO_MODE" = "sound_server" ] && command -v loginctl >/dev/null 2>&1; then
    run_root loginctl enable-linger "$TARGET_USER" >/dev/null 2>&1 || true
  fi

  UNIT_TMP="${TMP_WORK}/borix.service"
  cat > "$UNIT_TMP" <<EOF
[Unit]
Description=BORIX Network Audio Receiver (Bare-Metal)
After=network-online.target sound.target
Wants=network-online.target

[Service]
Type=simple
User=${TARGET_USER}
Group=${TARGET_GROUP}
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${INSTALL_DIR}/.env
Environment=NODE_ENV=production
ExecStart=${NODE_BIN} --max-old-space-size=${NODE_MAX_HEAP_MB} ${INSTALL_DIR}/server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  run_root cp "$UNIT_TMP" /etc/systemd/system/borix.service
  run_root systemctl daemon-reload
  run_root systemctl enable --now borix
  success "systemd service 'borix' enabled and started."
}

case "$INIT_SYSTEM" in
  openrc)  setup_openrc_services ;;
  systemd) setup_systemd_service ;;
  *)
    warn "No OpenRC or systemd init detected. Start BORIX manually with:"
    info "cd ${INSTALL_DIR} && NODE_ENV=production node --max-old-space-size=${NODE_MAX_HEAP_MB} server.mjs"
    ;;
esac

# ------------------------------------------------------------------------------
# Step 8: Health Check & Final Summary
# ------------------------------------------------------------------------------
section "Verifying BORIX"
HEALTH_OK="false"
_i=0
while [ "$_i" -lt 15 ]; do
  if fetch_to_stdout "http://127.0.0.1:${BORIX_PORT}/api/health" >/dev/null 2>&1; then
    HEALTH_OK="true"
    break
  fi
  sleep 1
  _i=$((_i + 1))
done

HOST_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || true)"
[ -z "$HOST_IP" ] && HOST_IP="$(hostname -i 2>/dev/null | awk '{print $1}' || echo 'localhost')"

if [ "$HEALTH_OK" = "true" ]; then
  success "BORIX ${NEW_VERSION} is up and healthy!"
else
  warn "BORIX started, but /api/health did not respond within 15s."
  if [ "$INIT_SYSTEM" = "openrc" ]; then
    info "Check logs: tail -n 50 /var/log/borix.log"
  elif [ "$INIT_SYSTEM" = "systemd" ]; then
    info "Check logs: journalctl -u borix -n 50 --no-pager"
  fi
fi

printf '\n'
info "Web UI:        http://${HOST_IP}:${BORIX_PORT}"
info "Kiosk Display: http://${HOST_IP}:${BORIX_PORT}/kiosk"
info "Update later:  ${INSTALL_DIR}/update.sh"
if [ "$AUDIO_MODE" = "sound_server" ]; then
  info "Real FFT EQ:   Supported — enable in Back-Office -> Hardware & Output"
else
  info "Audio Mode:    Direct ALSA (lowest RAM; simulated VFD EQ meter)"
fi
