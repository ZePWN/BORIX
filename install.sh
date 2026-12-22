#!/usr/bin/env bash
# ==============================================================================
# BORIX — Raspberry Pi Interactive Installer (GitHub Releases)
# ==============================================================================
# Installs Docker Engine + Compose v2, host PipeWire/ALSA audio packages,
# persistent folders, downloads precompiled BORIX Docker image archives
# (.tar / .tar.gz) from GitHub Releases, configures .env interactively,
# generates a self-contained docker-compose.yml + Caddyfile, and starts BORIX.
#
# Usage:
#   chmod +x install.sh && ./install.sh
#   curl -fsSL https://github.com/ZePWN/BORIX/releases/latest/download/install.sh | bash
#
# Updating an existing installation:
#   ~/borix/update.sh
#   ~/borix/update.sh --tag v1.2.0
#
# Optional flags:
#   --update              Update an existing install (keep .env, refresh images & configs)
#   --force               Re-download and reinstall even if already on the target version
#   --tag v1.0.0          Install or update to a specific release tag (default: latest)
#   --dir /path/to/borix  Install directory (default: ~/borix)
#   --data-dir /path      Persistent data directory (default: ~/.borix-data)
#   --skip-download       Skip downloading images from GitHub (use already loaded images)
# ==============================================================================

set -euo pipefail

# ------------------------------------------------------------------------------
# Release Configuration (Public Open-Source Repository)
# ------------------------------------------------------------------------------
GITHUB_REPO="ZePWN/BORIX"
DEFAULT_RELEASE_TAG="${BORIX_RELEASE_TAG:-latest}"
DEFAULT_BORIX_IMAGE="${BORIX_IMAGE:-borix:latest}"
DEFAULT_SOLOIST_IMAGE="${BORIX_SOLOIST_IMAGE:-borix-soloist:latest}"
SKIP_DOWNLOAD="false"
UPDATE_MODE="false"
FORCE_UPDATE="false"

# ------------------------------------------------------------------------------
# Terminal Colors & Logging Helpers
# ------------------------------------------------------------------------------
if [ -t 1 ]; then
  C_RESET='\033[0m'
  C_BOLD='\033[1m'
  C_DIM='\033[2m'
  C_AMBER='\033[33m'
  C_GREEN='\033[32m'
  C_RED='\033[31m'
  C_CYAN='\033[36m'
else
  C_RESET='' C_BOLD='' C_DIM='' C_AMBER='' C_GREEN='' C_RED='' C_CYAN=''
fi

info()    { printf "${C_CYAN}[BORIX]${C_RESET} %s\n" "$*"; }
success() { printf "${C_GREEN}[  OK ]${C_RESET} %s\n" "$*"; }
warn()    { printf "${C_AMBER}[WARN ]${C_RESET} %s\n" "$*"; }
err()     { printf "${C_RED}[ERROR]${C_RESET} %s\n" "$*" >&2; }
section() {
  printf "\n${C_BOLD}${C_AMBER}==> %s${C_RESET}\n" "$*"
}

# ------------------------------------------------------------------------------
# Argument Parsing
# ------------------------------------------------------------------------------
CLI_TAG=""
CLI_DIR=""
CLI_DATA_DIR=""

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
    --skip-download)
      SKIP_DOWNLOAD="true"
      shift
      ;;
    -h|--help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      err "Unknown argument: $1 (use --help for usage)"
      exit 1
      ;;
  esac
done

# ------------------------------------------------------------------------------
# User & Privilege Detection (keep files owned by the Pi user, never root)
# ------------------------------------------------------------------------------
if [ "$(id -u)" -eq 0 ]; then
  if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
    TARGET_USER="$SUDO_USER"
  else
    err "Please run install.sh as your regular Raspberry Pi user (not directly as root)."
    err "The script will call sudo automatically when installing system packages or Docker."
    exit 1
  fi
else
  TARGET_USER="$(id -un)"
fi

TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
HOST_UID="$(id -u "$TARGET_USER")"
HOST_GID="$(id -g "$TARGET_USER")"

if [ -z "$TARGET_HOME" ] || [ ! -d "$TARGET_HOME" ]; then
  err "Could not resolve home directory for user '${TARGET_USER}'."
  exit 1
fi

INSTALL_DIR="${CLI_DIR:-${TARGET_HOME}/borix}"
DATA_DIR="${CLI_DATA_DIR:-${TARGET_HOME}/.borix-data}"
RELEASE_TAG="${CLI_TAG:-$DEFAULT_RELEASE_TAG}"

run_sudo() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

run_as_user() {
  if [ "$(id -u)" -eq 0 ]; then
    sudo -u "$TARGET_USER" "$@"
  else
    "$@"
  fi
}

run_docker() {
  if [ "$(id -u)" -ne 0 ] && docker info >/dev/null 2>&1; then
    docker "$@"
  else
    run_sudo docker "$@"
  fi
}

# ------------------------------------------------------------------------------
# Interactive Input Helpers (work even when invoked via `curl ... | bash`)
# ------------------------------------------------------------------------------
TTY_IN="/dev/tty"
HAS_TTY="false"
if [ -r "$TTY_IN" ] && [ -w "$TTY_IN" ]; then
  HAS_TTY="true"
fi

prompt_text() {
  local label="$1"
  local default_val="${2:-}"
  local hint="${3:-}"
  local reply=""

  if [ "$HAS_TTY" != "true" ]; then
    printf '%s' "$default_val"
    return
  fi

  if [ -n "$hint" ]; then
    printf "${C_DIM}%s${C_RESET}\n" "$hint" >"$TTY_IN"
  fi

  if [ -n "$default_val" ]; then
    printf "${C_BOLD}%s${C_RESET} [${C_CYAN}%s${C_RESET}] (Enter to keep, '-' to clear): " "$label" "$default_val" >"$TTY_IN"
  else
    printf "${C_BOLD}%s${C_RESET} (Enter to skip): " "$label" >"$TTY_IN"
  fi

  IFS= read -r reply <"$TTY_IN" || reply=""
  if [ "$reply" = "-" ]; then
    printf ''
  elif [ -z "$reply" ]; then
    printf '%s' "$default_val"
  else
    printf '%s' "$reply"
  fi
}

prompt_secret() {
  local label="$1"
  local existing_val="${2:-}"
  local hint="${3:-}"
  local reply=""

  if [ "$HAS_TTY" != "true" ]; then
    printf '%s' "$existing_val"
    return
  fi

  if [ -n "$hint" ]; then
    printf "${C_DIM}%s${C_RESET}\n" "$hint" >"$TTY_IN"
  fi

  if [ -n "$existing_val" ]; then
    printf "${C_BOLD}%s${C_RESET} [${C_GREEN}saved${C_RESET}] (Enter to keep, '-' to clear): " "$label" >"$TTY_IN"
  else
    printf "${C_BOLD}%s${C_RESET} (input hidden, Enter to skip): " "$label" >"$TTY_IN"
  fi

  IFS= read -rs reply <"$TTY_IN" || reply=""
  printf '\n' >"$TTY_IN"

  if [ "$reply" = "-" ]; then
    printf ''
  elif [ -z "$reply" ]; then
    printf '%s' "$existing_val"
  else
    printf '%s' "$reply"
  fi
}

prompt_yes_no() {
  local question="$1"
  local default_yn="${2:-y}"
  local reply=""

  if [ "$HAS_TTY" != "true" ]; then
    [ "$default_yn" = "y" ]
    return
  fi

  if [ "$default_yn" = "y" ]; then
    printf "${C_BOLD}%s${C_RESET} [Y/n]: " "$question" >"$TTY_IN"
  else
    printf "${C_BOLD}%s${C_RESET} [y/N]: " "$question" >"$TTY_IN"
  fi

  IFS= read -r reply <"$TTY_IN" || reply=""
  reply="$(printf '%s' "$reply" | tr '[:upper:]' '[:lower:]')"
  if [ -z "$reply" ]; then
    [ "$default_yn" = "y" ]
  else
    [ "$reply" = "y" ] || [ "$reply" = "yes" ]
  fi
}

# Safely read a KEY=VALUE entry from an existing .env without sourcing arbitrary code
read_env_val() {
  local file="$1"
  local key="$2"
  local line=""
  [ -f "$file" ] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  line="${line#*=}"
  # Strip optional surrounding single or double quotes
  line="${line#\"}"
  line="${line%\"}"
  line="${line#\'}"
  line="${line%\'}"
  printf '%s' "$line"
}

# Escape value safely inside double-quoted .env entries
env_quote() {
  local val="$1"
  val="${val//\\/\\\\}"
  val="${val//\"/\\\"}"
  val="${val//\$/\\\$}"
  printf '"%s"' "$val"
}

# ------------------------------------------------------------------------------
# Architecture & LAN IP Detection
# ------------------------------------------------------------------------------
detect_arch() {
  local raw
  raw="$(uname -m)"
  case "$raw" in
    aarch64|arm64) echo "arm64" ;;
    armv7l|armv7*|armhf) echo "armv7" ;;
    x86_64|amd64) echo "amd64" ;;
    *) echo "$raw" ;;
  esac
}

detect_lan_ip() {
  hostname -I 2>/dev/null | awk '{print $1}' || echo "localhost"
}

ARCH="$(detect_arch)"
LAN_IP="$(detect_lan_ip)"

printf "\n${C_BOLD}${C_AMBER}====================================================${C_RESET}\n"
if [ "$UPDATE_MODE" = "true" ]; then
  printf "${C_BOLD}  BORIX — Raspberry Pi Updater${C_RESET}\n"
else
  printf "${C_BOLD}  BORIX — Raspberry Pi Release Installer${C_RESET}\n"
fi
printf "${C_DIM}  User: %s (UID %s:%s)  |  Arch: %s  |  IP: %s${C_RESET}\n" "$TARGET_USER" "$HOST_UID" "$HOST_GID" "$ARCH" "$LAN_IP"
printf "${C_BOLD}${C_AMBER}====================================================${C_RESET}\n"

if [ "$UPDATE_MODE" = "true" ]; then
  if ! command -v docker >/dev/null 2>&1; then
    err "Docker is not installed yet. Run install.sh without --update for first-time setup."
    exit 1
  fi
  if ! command -v jq >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    info "Installing missing update tools (curl, jq)..."
    run_sudo apt-get update -qq
    run_sudo apt-get install -y --no-install-recommends curl jq ca-certificates
  fi
else
  if ! command -v apt-get >/dev/null 2>&1; then
    err "This installer expects Raspberry Pi OS / Debian / Ubuntu (apt-get not found)."
    exit 1
  fi

  # ----------------------------------------------------------------------------
  # Step 1: Install Required Host System Packages & Configure PipeWire Audio
  # ----------------------------------------------------------------------------
  section "1/6 Installing host packages and PipeWire audio stack"

  info "Updating apt package index and installing required host packages..."
  run_sudo apt-get update -qq
  run_sudo apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gzip \
    jq \
    openssl \
    alsa-utils \
    pipewire \
    pipewire-pulse \
    pipewire-alsa \
    wireplumber

  info "Adding '${TARGET_USER}' to the 'audio' group..."
  run_sudo usermod -aG audio "$TARGET_USER" || true

  if command -v loginctl >/dev/null 2>&1; then
    info "Enabling systemd user lingering for '${TARGET_USER}' (keeps PipeWire alive after logout/reboot)..."
    run_sudo loginctl enable-linger "$TARGET_USER" || warn "Could not enable linger automatically."
  fi

  if command -v systemctl >/dev/null 2>&1; then
    info "Starting PipeWire & WirePlumber user audio services..."
    run_as_user env XDG_RUNTIME_DIR="/run/user/${HOST_UID}" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${HOST_UID}/bus" \
      systemctl --user enable --now pipewire pipewire-pulse wireplumber >/dev/null 2>&1 || \
      warn "PipeWire user service could not be started in this shell; it will start automatically after reboot."
  fi

  success "Host packages and audio stack configured."

  # ----------------------------------------------------------------------------
  # Step 2: Install Docker Engine & Docker Compose v2
  # ----------------------------------------------------------------------------
  section "2/6 Checking Docker Engine and Docker Compose"

  if ! command -v docker >/dev/null 2>&1; then
    info "Docker not found. Installing Docker Engine via official get.docker.com script..."
    curl -fsSL https://get.docker.com | run_sudo sh
    success "Docker Engine installed."
  else
    success "Docker already installed: $(docker --version)"
  fi

  if ! run_docker compose version >/dev/null 2>&1; then
    info "Installing docker-compose-plugin..."
    run_sudo apt-get install -y --no-install-recommends docker-compose-plugin
  fi

  run_sudo systemctl enable --now docker >/dev/null 2>&1 || true
  run_sudo usermod -aG docker "$TARGET_USER" || true

  success "Docker Compose ready: $(run_docker compose version)"

  # ----------------------------------------------------------------------------
  # Step 3: Create Self-Contained Install & Persistent Data Folders
  # ----------------------------------------------------------------------------
  section "3/6 Preparing BORIX directories"

  if [ -z "$CLI_DIR" ] && [ "$HAS_TTY" = "true" ]; then
    INSTALL_DIR="$(prompt_text "Install directory" "$INSTALL_DIR" "Self-contained folder for docker-compose.yml, .env, Caddyfile, and soloist/")"
  fi

  if [ -z "$CLI_DATA_DIR" ] && [ "$HAS_TTY" = "true" ]; then
    DATA_DIR="$(prompt_text "Persistent data directory" "$DATA_DIR" "Stores BORIX config, stations, encrypted Spotify OAuth, 2FA, and Soloist cache.")"
  fi
fi

# Expand leading tilde if entered interactively or passed on CLI
INSTALL_DIR="${INSTALL_DIR/#\~/$TARGET_HOME}"
ENV_FILE="${INSTALL_DIR}/.env"

if [ "$UPDATE_MODE" = "true" ]; then
  if [ ! -f "$ENV_FILE" ]; then
    err "No existing BORIX installation found at ${ENV_FILE}."
    err "Run install.sh without --update first (or pass --dir /path/to/borix)."
    exit 1
  fi
  if [ -z "$CLI_DATA_DIR" ]; then
    SAVED_DATA_DIR="$(read_env_val "$ENV_FILE" BORIX_HOST_DATA_DIR)"
    if [ -n "$SAVED_DATA_DIR" ]; then
      DATA_DIR="$SAVED_DATA_DIR"
    fi
  fi
fi

DATA_DIR="${DATA_DIR/#\~/$TARGET_HOME}"

mkdir -p "$INSTALL_DIR/soloist" "$DATA_DIR/soloist"
run_sudo chown -R "${HOST_UID}:${HOST_GID}" "$INSTALL_DIR" "$DATA_DIR"
chmod 700 "$DATA_DIR"

if [ "$UPDATE_MODE" != "true" ]; then
  success "Created ${INSTALL_DIR} and ${DATA_DIR} (owned by ${TARGET_USER})."
fi

# ------------------------------------------------------------------------------
# Step 4: Configuration (.env) — Interactive on Install, Preserved on Update
# ------------------------------------------------------------------------------
EXISTING_VERSION="$(read_env_val "$ENV_FILE" BORIX_VERSION)"
EXISTING_PORT="$(read_env_val "$ENV_FILE" PORT)"
EXISTING_APP_URL="$(read_env_val "$ENV_FILE" APP_URL)"
EXISTING_DEVICE_NAME="$(read_env_val "$ENV_FILE" BORIX_DEVICE_NAME)"
EXISTING_AUDIO_DEVICE="$(read_env_val "$ENV_FILE" BORIX_AUDIO_DEVICE)"
EXISTING_SPOTIFY_CLIENT_ID="$(read_env_val "$ENV_FILE" SPOTIFY_CLIENT_ID)"
EXISTING_SPOTIFY_CLIENT_SECRET="$(read_env_val "$ENV_FILE" SPOTIFY_CLIENT_SECRET)"
EXISTING_SOLOIST_KEY="$(read_env_val "$ENV_FILE" SPOTIFY_SOLOIST_API_KEY)"
EXISTING_DOMAIN="$(read_env_val "$ENV_FILE" BORIX_DOMAIN)"
EXISTING_CF_TOKEN="$(read_env_val "$ENV_FILE" CLOUDFLARE_API_TOKEN)"
EXISTING_INTERNAL_TOKEN="$(read_env_val "$ENV_FILE" BORIX_INTERNAL_TOKEN)"
EXISTING_ADMIN_PIN="$(read_env_val "$ENV_FILE" BORIX_ADMIN_PIN)"
EXISTING_ENC_KEY="$(read_env_val "$ENV_FILE" BORIX_AUTH_ENCRYPTION_KEY)"
EXISTING_BORIX_IMAGE="$(read_env_val "$ENV_FILE" BORIX_IMAGE)"
EXISTING_SOLOIST_IMAGE="$(read_env_val "$ENV_FILE" BORIX_SOLOIST_IMAGE)"

PORT="${EXISTING_PORT:-3000}"
DEVICE_NAME="${EXISTING_DEVICE_NAME:-BORIX}"

if [ "$UPDATE_MODE" = "true" ]; then
  section "1/3 Preserving existing BORIX configuration (${ENV_FILE})"
  BORIX_DOMAIN="$EXISTING_DOMAIN"
  CLOUDFLARE_API_TOKEN="$EXISTING_CF_TOKEN"
  if [ -n "$BORIX_DOMAIN" ] && [ -n "$CLOUDFLARE_API_TOKEN" ]; then
    USE_HTTPS="true"
  else
    USE_HTTPS="false"
  fi
  APP_URL="${EXISTING_APP_URL:-http://${LAN_IP}:${PORT}}"
  SPOTIFY_CLIENT_ID="$EXISTING_SPOTIFY_CLIENT_ID"
  SPOTIFY_CLIENT_SECRET="$EXISTING_SPOTIFY_CLIENT_SECRET"
  SPOTIFY_SOLOIST_API_KEY="$EXISTING_SOLOIST_KEY"
  BORIX_AUDIO_DEVICE="${EXISTING_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}"
  if [ -n "$EXISTING_INTERNAL_TOKEN" ] && [ "$EXISTING_INTERNAL_TOKEN" != "change-me-local-spotify-bridge-token" ]; then
    BORIX_INTERNAL_TOKEN="$EXISTING_INTERNAL_TOKEN"
  else
    BORIX_INTERNAL_TOKEN="$(openssl rand -hex 24)"
  fi
  success "Loaded existing settings (version: ${EXISTING_VERSION:-unknown}, HTTPS: ${USE_HTTPS})."
else
  section "4/6 Interactive BORIX configuration (press Enter to skip any optional item)"

  # Optional Cloudflare HTTPS
  BORIX_DOMAIN=""
  CLOUDFLARE_API_TOKEN=""
  USE_HTTPS="false"

  default_https="n"
  if [ -n "$EXISTING_DOMAIN" ] && [ -n "$EXISTING_CF_TOKEN" ]; then
    default_https="y"
  fi

  printf "\n"
  if prompt_yes_no "Configure Cloudflare HTTPS reverse proxy (Caddy + DNS-01 TLS)?" "$default_https"; then
    BORIX_DOMAIN="$(prompt_text "BORIX_DOMAIN (e.g. radio.example.com)" "$EXISTING_DOMAIN")"
    CLOUDFLARE_API_TOKEN="$(prompt_secret "CLOUDFLARE_API_TOKEN (Zone:Read + DNS:Edit)" "$EXISTING_CF_TOKEN")"
    if [ -n "$BORIX_DOMAIN" ] && [ -n "$CLOUDFLARE_API_TOKEN" ]; then
      USE_HTTPS="true"
    else
      warn "Either domain or Cloudflare token was skipped — Caddy HTTPS will not be started automatically."
    fi
  fi

  # APP_URL (auto-suggest https://domain if HTTPS enabled, otherwise http://pi-ip:3000)
  SUGGESTED_APP_URL="$EXISTING_APP_URL"
  if [ -z "$SUGGESTED_APP_URL" ]; then
    if [ "$USE_HTTPS" = "true" ]; then
      SUGGESTED_APP_URL="https://${BORIX_DOMAIN}"
    else
      SUGGESTED_APP_URL="http://${LAN_IP}:${PORT}"
    fi
  fi

  printf "\n"
  APP_URL="$(prompt_text "APP_URL" "$SUGGESTED_APP_URL" "Public or LAN URL used for BORIX links and Spotify OAuth callbacks (e.g. https://radio.example.com or http://${LAN_IP}:${PORT}).")"
  if [ -z "$APP_URL" ]; then
    APP_URL="http://${LAN_IP}:${PORT}"
  fi

  # Spotify Web API Keys (OAuth for browsing/playing playlists)
  printf "\n"
  SPOTIFY_CLIENT_ID="$(prompt_text "SPOTIFY_CLIENT_ID" "$EXISTING_SPOTIFY_CLIENT_ID" "From developer.spotify.com/dashboard — optional, skip if you only use Radio.")"
  SPOTIFY_CLIENT_SECRET="$(prompt_secret "SPOTIFY_CLIENT_SECRET" "$EXISTING_SPOTIFY_CLIENT_SECRET")"

  # Spotify Soloist API Key
  printf "\n"
  SPOTIFY_SOLOIST_API_KEY="$(prompt_secret "SPOTIFY_SOLOIST_API_KEY" "$EXISTING_SOLOIST_KEY" "Spotify Soloist developer API key — optional, skip if not using Soloist yet.")"

  # Optional Audio Device Selection
  printf "\n"
  DEFAULT_AUDIO="${EXISTING_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}"
  if command -v aplay >/dev/null 2>&1; then
    APLAY_CARDS="$(aplay -l 2>/dev/null | grep -E '^card ' || true)"
    if [ -n "$APLAY_CARDS" ]; then
      printf "${C_DIM}Detected ALSA playback devices:\n%s${C_RESET}\n" "$APLAY_CARDS"
    fi
  fi
  BORIX_AUDIO_DEVICE="$(prompt_text "BORIX_AUDIO_DEVICE" "$DEFAULT_AUDIO" "Examples: plughw:CARD=Headphones,DEV=0 (3.5mm jack), plughw:CARD=DAC,DEV=0 (USB DAC), or default.")"
  if [ -z "$BORIX_AUDIO_DEVICE" ]; then
    BORIX_AUDIO_DEVICE="plughw:CARD=Headphones,DEV=0"
  fi

  # Auto-generate internal bridge token on fresh install
  if [ -n "$EXISTING_INTERNAL_TOKEN" ] && [ "$EXISTING_INTERNAL_TOKEN" != "change-me-local-spotify-bridge-token" ]; then
    BORIX_INTERNAL_TOKEN="$EXISTING_INTERNAL_TOKEN"
  else
    BORIX_INTERNAL_TOKEN="$(openssl rand -hex 24)"
  fi
fi

# ------------------------------------------------------------------------------
# Step 5: Download & Load Precompiled Images from GitHub Releases
# ------------------------------------------------------------------------------
if [ "$UPDATE_MODE" = "true" ]; then
  section "2/3 Checking GitHub Releases and loading updated Docker images"
else
  section "5/6 Downloading and loading precompiled Docker images"
fi

BORIX_VERSION="$EXISTING_VERSION"
BORIX_IMAGE="${EXISTING_BORIX_IMAGE:-$DEFAULT_BORIX_IMAGE}"
BORIX_SOLOIST_IMAGE="${EXISTING_SOLOIST_IMAGE:-$DEFAULT_SOLOIST_IMAGE}"

fetch_release_json() {
  local repo="$1"
  local tag="$2"
  local api_url=""

  if [ "$tag" = "latest" ]; then
    api_url="https://api.github.com/repos/${repo}/releases/latest"
  else
    api_url="https://api.github.com/repos/${repo}/releases/tags/${tag}"
  fi

  curl -fsSL \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "$api_url"
}

# Match best .tar / .tar.gz / .tgz release asset for a service ("borix" or "soloist")
find_matching_asset() {
  local release_json="$1"
  local kind="$2"
  local arch="$3"

  local arch_regex=""
  case "$arch" in
    arm64) arch_regex="arm64|aarch64" ;;
    armv7) arch_regex="armv7|arm-v7|armhf|arm32" ;;
    amd64) arch_regex="amd64|x86_64|x64" ;;
    *)     arch_regex="$arch" ;;
  esac

  # Filter to tar/tar.gz/tgz assets belonging to the requested service
  local candidates=""
  if [ "$kind" = "soloist" ]; then
    candidates="$(printf '%s' "$release_json" | jq -c '
      [.assets[] | select(
        (.name | test("\\.(tar\\.gz|tgz|tar)$"; "i")) and
        (.name | test("soloist"; "i"))
      )]
    ')"
  else
    candidates="$(printf '%s' "$release_json" | jq -c '
      [.assets[] | select(
        (.name | test("\\.(tar\\.gz|tgz|tar)$"; "i")) and
        (.name | test("borix"; "i")) and
        (.name | test("soloist"; "i") | not)
      )]
    ')"
  fi

  local count
  count="$(printf '%s' "$candidates" | jq 'length')"
  if [ "$count" -eq 0 ]; then
    return 1
  fi

  # Prefer an asset whose filename matches the detected CPU architecture
  local arch_match
  arch_match="$(printf '%s' "$candidates" | jq -c --arg re "$arch_regex" '
    [.[] | select(.name | test($re; "i"))] | .[0] // empty
  ')"

  if [ -n "$arch_match" ]; then
    printf '%s' "$arch_match"
    return 0
  fi

  # Otherwise fall back to the first matching archive (e.g. single-arch release)
  printf '%s' "$candidates" | jq -c '.[0]'
}

download_and_load_asset() {
  local asset_json="$1"
  local fallback_image="$2"
  local label="$3"

  local name dl_url tmp_file load_out loaded_img
  name="$(printf '%s' "$asset_json" | jq -r '.name')"
  dl_url="$(printf '%s' "$asset_json" | jq -r '.browser_download_url')"

  tmp_file="$(mktemp "${TMPDIR:-/tmp}/borix-img-XXXXXX-${name}")"
  # Ensure temporary archive is always cleaned up even on error/interrupt
  trap "rm -f $(printf '%q' "$tmp_file")" RETURN

  info "Downloading ${label} (${name})..."
  curl -fL --progress-bar -o "$tmp_file" "$dl_url"

  info "Loading ${name} into Docker (this may take a minute on a Raspberry Pi)..."
  load_out="$(run_docker load -i "$tmp_file")"
  printf '%s\n' "$load_out" >&2

  # Remove downloaded tarball immediately to free SD card space before next image
  rm -f "$tmp_file"
  trap - RETURN

  loaded_img="$(printf '%s\n' "$load_out" | awk -F'Loaded image: ' '/Loaded image: /{print $2}' | tail -n 1 | tr -d '\r')"
  if [ -n "$loaded_img" ]; then
    printf '%s' "$loaded_img"
  else
    printf '%s' "$fallback_image"
  fi
}

RESOLVED_TAG=""
if [ "$SKIP_DOWNLOAD" = "true" ]; then
  warn "Skipping GitHub Release image download (--skip-download)."
else
  info "Fetching release '${RELEASE_TAG}' from https://github.com/${GITHUB_REPO}..."
  RELEASE_JSON=""
  if RELEASE_JSON="$(fetch_release_json "$GITHUB_REPO" "$RELEASE_TAG" 2>/dev/null)" && [ -n "$RELEASE_JSON" ]; then
    RESOLVED_TAG="$(printf '%s' "$RELEASE_JSON" | jq -r '.tag_name // ""')"
    success "Found release ${RESOLVED_TAG:-unknown} (detected arch: ${ARCH})."

    if [ "$UPDATE_MODE" = "true" ] && [ "$FORCE_UPDATE" != "true" ] && [ -n "$EXISTING_VERSION" ] && [ -n "$RESOLVED_TAG" ] && [ "$EXISTING_VERSION" = "$RESOLVED_TAG" ]; then
      success "BORIX is already up to date on release ${RESOLVED_TAG}."
      if [ "$HAS_TTY" = "true" ]; then
        if ! prompt_yes_no "Re-download images and refresh configuration anyway?" "n"; then
          info "No changes made."
          exit 0
        fi
      else
        info "Pass --force to re-download and reinstall ${RESOLVED_TAG}."
        exit 0
      fi
    fi

    BORIX_ASSET="$(find_matching_asset "$RELEASE_JSON" "borix" "$ARCH" || true)"
    if [ -n "$BORIX_ASSET" ]; then
      BORIX_IMAGE="$(download_and_load_asset "$BORIX_ASSET" "$BORIX_IMAGE" "BORIX app image")"
      success "Loaded BORIX image: ${BORIX_IMAGE}"
    else
      warn "No matching BORIX .tar/.tar.gz asset found in release ${RESOLVED_TAG:-unknown} (expected filename containing 'borix')."
    fi

    SOLOIST_ASSET="$(find_matching_asset "$RELEASE_JSON" "soloist" "$ARCH" || true)"
    if [ -n "$SOLOIST_ASSET" ]; then
      BORIX_SOLOIST_IMAGE="$(download_and_load_asset "$SOLOIST_ASSET" "$BORIX_SOLOIST_IMAGE" "BORIX Soloist image")"
      success "Loaded Soloist image: ${BORIX_SOLOIST_IMAGE}"
    else
      warn "No matching Soloist .tar/.tar.gz asset found in release ${RESOLVED_TAG:-unknown} (expected filename containing 'soloist')."
    fi

    if [ -n "$RESOLVED_TAG" ]; then
      BORIX_VERSION="$RESOLVED_TAG"
    fi

    if [ "$UPDATE_MODE" = "true" ] && [ "$USE_HTTPS" = "true" ]; then
      info "Pulling latest Caddy Cloudflare image..."
      run_docker pull ghcr.io/caddybuilds/caddy-cloudflare:alpine || warn "Could not pull latest Caddy image; keeping current cached image."
    fi
  else
    warn "Could not fetch release '${RELEASE_TAG}' from https://github.com/${GITHUB_REPO}/releases."
    if [ "$UPDATE_MODE" = "true" ]; then
      err "Update aborted because release metadata could not be downloaded."
      exit 1
    fi
    warn "Verify that a published release exists, or load images manually with: docker load -i <file>.tar.gz"
  fi
fi

# ------------------------------------------------------------------------------
# Step 6: Write .env, docker-compose.yml, Caddyfile, update.sh & Start Stack
# ------------------------------------------------------------------------------
if [ "$UPDATE_MODE" = "true" ]; then
  section "3/3 Refreshing configuration, update helper, and restarting BORIX"
else
  section "6/6 Generating configuration files and starting BORIX"
fi

cat >"$ENV_FILE" <<EOF
# BORIX Environment Configuration (generated by install.sh)
BORIX_VERSION=$(env_quote "$BORIX_VERSION")
BORIX_IMAGE=$(env_quote "$BORIX_IMAGE")
BORIX_SOLOIST_IMAGE=$(env_quote "$BORIX_SOLOIST_IMAGE")

PORT=${PORT}
HOST_UID=${HOST_UID}
HOST_GID=${HOST_GID}
BORIX_DATA_DIR=/app/data
BORIX_HOST_DATA_DIR=$(env_quote "$DATA_DIR")

APP_URL=$(env_quote "$APP_URL")
BORIX_DEVICE_NAME=$(env_quote "$DEVICE_NAME")
BORIX_AUDIO_DEVICE=$(env_quote "$BORIX_AUDIO_DEVICE")
BORIX_INTERNAL_TOKEN=$(env_quote "$BORIX_INTERNAL_TOKEN")
BORIX_ADMIN_PIN=$(env_quote "$EXISTING_ADMIN_PIN")
BORIX_AUTH_ENCRYPTION_KEY=$(env_quote "$EXISTING_ENC_KEY")

# Spotify Web API (OAuth — Connect/Disconnect managed in Back-Office -> Spotify)
SPOTIFY_CLIENT_ID=$(env_quote "$SPOTIFY_CLIENT_ID")
SPOTIFY_CLIENT_SECRET=$(env_quote "$SPOTIFY_CLIENT_SECRET")

# Spotify Soloist (Headless Spotify Connect Receiver)
SPOTIFY_SOLOIST_API_KEY=$(env_quote "$SPOTIFY_SOLOIST_API_KEY")
SOLOIST_WS_URL="ws://127.0.0.1:8080"

# Optional Caddy Reverse Proxy + Cloudflare DNS-01 HTTPS (--profile https)
BORIX_DOMAIN=$(env_quote "$BORIX_DOMAIN")
CLOUDFLARE_API_TOKEN=$(env_quote "$CLOUDFLARE_API_TOKEN")
EOF

chmod 600 "$ENV_FILE"

# Self-contained docker-compose.yml referencing preloaded images (zero building on Pi)
COMPOSE_FILE="${INSTALL_DIR}/docker-compose.yml"
cat >"$COMPOSE_FILE" <<'EOF'
services:
  borix:
    image: ${BORIX_IMAGE:-borix:latest}
    container_name: borix
    restart: unless-stopped
    user: "${HOST_UID:-1000}:${HOST_GID:-1000}"
    network_mode: host
    devices:
      - /dev/snd:/dev/snd
    group_add:
      - audio
    environment:
      NODE_ENV: production
      PORT: ${PORT:-3000}
      BORIX_DATA_DIR: /app/data
      BORIX_ADMIN_PIN: ${BORIX_ADMIN_PIN:-}
      BORIX_AUTH_ENCRYPTION_KEY: ${BORIX_AUTH_ENCRYPTION_KEY:-}
      BORIX_INTERNAL_TOKEN: ${BORIX_INTERNAL_TOKEN:-change-me-local-spotify-bridge-token}
      BORIX_DEVICE_NAME: ${BORIX_DEVICE_NAME:-BORIX}
      BORIX_AUDIO_DEVICE: ${BORIX_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}
      XDG_RUNTIME_DIR: /run/user/${HOST_UID:-1000}
      PULSE_SERVER: unix:/run/user/${HOST_UID:-1000}/pulse/native
      APP_URL: ${APP_URL:-http://localhost:3000}
      SPOTIFY_CLIENT_ID: ${SPOTIFY_CLIENT_ID:-}
      SPOTIFY_CLIENT_SECRET: ${SPOTIFY_CLIENT_SECRET:-}
      SOLOIST_WS_URL: ${SOLOIST_WS_URL:-ws://127.0.0.1:8080}
    volumes:
      - ${BORIX_HOST_DATA_DIR:-../.borix-data}:/app/data
      - /run/user/${HOST_UID:-1000}:/run/user/${HOST_UID:-1000}
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3

  borix-soloist:
    image: ${BORIX_SOLOIST_IMAGE:-borix-soloist:latest}
    container_name: borix-soloist
    restart: unless-stopped
    user: "${HOST_UID:-1000}:${HOST_GID:-1000}"
    depends_on:
      - borix
    network_mode: host
    devices:
      - /dev/snd:/dev/snd
    group_add:
      - audio
    environment:
      BORIX_DEVICE_NAME: ${BORIX_DEVICE_NAME:-BORIX}
      BORIX_AUDIO_DEVICE: ${BORIX_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}
      SPOTIFY_SOLOIST_API_KEY: ${SPOTIFY_SOLOIST_API_KEY:-}
      SOLOIST_WS_BIND: 127.0.0.1:8080
      HOME: /data
      XDG_CACHE_HOME: /data/cache
      XDG_RUNTIME_DIR: /run/user/${HOST_UID:-1000}
      PULSE_SERVER: unix:/run/user/${HOST_UID:-1000}/pulse/native
    volumes:
      - ./soloist/soloist:/usr/local/bin/soloist:ro
      - ${BORIX_HOST_DATA_DIR:-../.borix-data}/soloist:/data
      - /run/user/${HOST_UID:-1000}:/run/user/${HOST_UID:-1000}

  borix-caddy:
    profiles:
      - https
    image: ghcr.io/caddybuilds/caddy-cloudflare:alpine
    container_name: borix-caddy
    restart: unless-stopped
    depends_on:
      - borix
    network_mode: host
    environment:
      BORIX_DOMAIN: ${BORIX_DOMAIN:-}
      CLOUDFLARE_API_TOKEN: ${CLOUDFLARE_API_TOKEN:-}
      PORT: ${PORT:-3000}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config

volumes:
  caddy_data:
  caddy_config:
EOF

# Self-contained Caddyfile for Cloudflare DNS-01 TLS + unbuffered SSE
CADDYFILE="${INSTALL_DIR}/Caddyfile"
cat >"$CADDYFILE" <<'EOF'
# BORIX Reverse Proxy (Caddy + Cloudflare DNS-01 TLS)
# Start with: docker compose --profile https up -d

{
	# Optional: uncomment to receive ACME certificate expiry notices
	# email you@example.com
}

{$BORIX_DOMAIN} {
	tls {
		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
		# Bypass local router/Pi-hole split-DNS caches during ACME TXT propagation checks
		resolvers 1.1.1.1 1.0.0.1
	}

	encode zstd gzip

	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "SAMEORIGIN"
		Referrer-Policy "strict-origin-when-cross-origin"
		-Server
	}

	# Stream live Server-Sent Events without buffering
	handle /api/events* {
		reverse_proxy 127.0.0.1:{$PORT:3000} {
			flush_interval -1
			header_up X-Forwarded-Proto {scheme}
			header_up X-Forwarded-Host {host}
		}
	}

	# Proxy web UI, PWA assets, REST API, and Spotify OAuth callback
	handle {
		reverse_proxy 127.0.0.1:{$PORT:3000} {
			header_up X-Forwarded-Proto {scheme}
			header_up X-Forwarded-Host {host}
		}
	}
}
EOF

# Generate standalone helper script (~/borix/update.sh) that self-updates via GitHub Releases
UPDATE_SCRIPT="${INSTALL_DIR}/update.sh"
LOCAL_INSTALLER="${INSTALL_DIR}/.install.sh"

cat >"$UPDATE_SCRIPT" <<'EOF'
#!/usr/bin/env bash
# ==============================================================================
# BORIX — Quick Updater Helper
# ==============================================================================
# Fetches the latest install.sh from https://github.com/ZePWN/BORIX/releases
# (falling back to the local saved copy) and updates BORIX images, Compose
# configuration, Caddyfile, and this helper while preserving .env and data.
#
# Usage:
#   ./update.sh                 # Update to latest GitHub Release
#   ./update.sh --tag v1.2.0    # Update or roll back to a specific tag
#   ./update.sh --force         # Reinstall even if already on latest tag
# ==============================================================================

set -euo pipefail

GITHUB_REPO="ZePWN/BORIX"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LOCAL_FALLBACK="${SCRIPT_DIR}/.install.sh"

TARGET_TAG="latest"
ARGS=("$@")
i=0
while [ "$i" -lt "${#ARGS[@]}" ]; do
  case "${ARGS[$i]}" in
    --tag)
      if [ $((i + 1)) -lt "${#ARGS[@]}" ]; then
        TARGET_TAG="${ARGS[$((i + 1))]}"
      fi
      i=$((i + 2))
      ;;
    -h|--help)
      sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      i=$((i + 1))
      ;;
  esac
done

if [ "$TARGET_TAG" = "latest" ]; then
  REMOTE_URL="https://github.com/${GITHUB_REPO}/releases/latest/download/install.sh"
else
  REMOTE_URL="https://github.com/${GITHUB_REPO}/releases/download/${TARGET_TAG}/install.sh"
fi

TMP_INSTALLER="$(mktemp "${TMPDIR:-/tmp}/borix-install-XXXXXX.sh")"
trap "rm -f $(printf '%q' "$TMP_INSTALLER")" EXIT

printf '[BORIX] Fetching updater from %s ...\n' "$REMOTE_URL"
if curl -fsSL "$REMOTE_URL" -o "$TMP_INSTALLER" 2>/dev/null && head -n 1 "$TMP_INSTALLER" | grep -q '^#!.*bash'; then
  chmod +x "$TMP_INSTALLER"
  bash "$TMP_INSTALLER" --update --dir "$SCRIPT_DIR" "$@"
elif [ -f "$LOCAL_FALLBACK" ]; then
  printf '[BORIX] Release install.sh unavailable; using local saved updater (%s).\n' "$LOCAL_FALLBACK"
  bash "$LOCAL_FALLBACK" --update --dir "$SCRIPT_DIR" "$@"
else
  printf '[ERROR] Could not download install.sh from %s and no local fallback found at %s.\n' "$REMOTE_URL" "$LOCAL_FALLBACK" >&2
  exit 1
fi
EOF
chmod +x "$UPDATE_SCRIPT"

# Save a local fallback copy of install.sh inside the install folder
if [ -f "$0" ] && grep -q "BORIX — Raspberry Pi Interactive Installer" "$0" 2>/dev/null; then
  if [ "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")" != "$LOCAL_INSTALLER" ]; then
    cp "$0" "$LOCAL_INSTALLER"
    chmod +x "$LOCAL_INSTALLER"
  fi
elif [ "$SKIP_DOWNLOAD" != "true" ]; then
  if [ -n "$RESOLVED_TAG" ]; then
    SELF_URL="https://github.com/${GITHUB_REPO}/releases/download/${RESOLVED_TAG}/install.sh"
  else
    SELF_URL="https://github.com/${GITHUB_REPO}/releases/latest/download/install.sh"
  fi
  if curl -fsSL "$SELF_URL" -o "${LOCAL_INSTALLER}.tmp" 2>/dev/null && head -n 1 "${LOCAL_INSTALLER}.tmp" | grep -q '^#!.*bash'; then
    mv "${LOCAL_INSTALLER}.tmp" "$LOCAL_INSTALLER"
    chmod +x "$LOCAL_INSTALLER"
  else
    rm -f "${LOCAL_INSTALLER}.tmp"
  fi
fi

run_sudo chown -R "${HOST_UID}:${HOST_GID}" "$INSTALL_DIR" "$DATA_DIR"
success "Generated ${ENV_FILE}, ${COMPOSE_FILE}, ${CADDYFILE}, and ${UPDATE_SCRIPT}."

# Launch containers only if the BORIX image is present locally
SOLOIST_BIN_PATH="${INSTALL_DIR}/soloist/soloist"
HAS_BORIX_IMG="false"
HAS_SOLOIST_IMG="false"
run_docker image inspect "$BORIX_IMAGE" >/dev/null 2>&1 && HAS_BORIX_IMG="true"
run_docker image inspect "$BORIX_SOLOIST_IMAGE" >/dev/null 2>&1 && HAS_SOLOIST_IMG="true"

STARTED_SERVICES=()
HEALTHY="false"
if [ "$HAS_BORIX_IMG" = "true" ]; then
  COMPOSE_ARGS=(compose --project-directory "$INSTALL_DIR" -f "$COMPOSE_FILE")
  SERVICES_TO_START=(borix)

  if [ "$HAS_SOLOIST_IMG" = "true" ] && [ -x "$SOLOIST_BIN_PATH" ] && [ -n "$SPOTIFY_SOLOIST_API_KEY" ]; then
    SERVICES_TO_START+=(borix-soloist)
  fi

  if [ "$USE_HTTPS" = "true" ]; then
    COMPOSE_ARGS+=(--profile https)
    SERVICES_TO_START+=(borix-caddy)
  fi

  info "Starting containers: ${SERVICES_TO_START[*]}..."
  run_docker "${COMPOSE_ARGS[@]}" up -d --remove-orphans "${SERVICES_TO_START[@]}"
  STARTED_SERVICES=("${SERVICES_TO_START[@]}")

  # Wait briefly for BORIX health check
  info "Waiting for BORIX to respond on http://127.0.0.1:${PORT}/api/health ..."
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      HEALTHY="true"
      break
    fi
    sleep 1
  done

  if [ "$HEALTHY" = "true" ]; then
    success "BORIX is online and healthy!"
  else
    warn "BORIX container started but did not answer /api/health yet. Check: docker logs borix"
  fi
else
  warn "Image '${BORIX_IMAGE}' is not loaded in Docker yet, so containers were not started."
  info "Load your image archive with 'docker load -i <borix-image>.tar.gz' and start with:"
  info "  cd ${INSTALL_DIR} && docker compose up -d"
fi

# Prompt before pruning old Docker images after a healthy update
if [ "$UPDATE_MODE" = "true" ] && [ "$HEALTHY" = "true" ]; then
  printf "\n"
  if prompt_yes_no "Prune old unused Docker images to free SD card space?" "n"; then
    info "Pruning dangling Docker images..."
    run_docker image prune -f
    if [ -n "$EXISTING_BORIX_IMAGE" ] && [ "$EXISTING_BORIX_IMAGE" != "$BORIX_IMAGE" ]; then
      run_docker image rm "$EXISTING_BORIX_IMAGE" >/dev/null 2>&1 || true
    fi
    if [ -n "$EXISTING_SOLOIST_IMAGE" ] && [ "$EXISTING_SOLOIST_IMAGE" != "$BORIX_SOLOIST_IMAGE" ]; then
      run_docker image rm "$EXISTING_SOLOIST_IMAGE" >/dev/null 2>&1 || true
    fi
    success "Old unused BORIX Docker images pruned."
  else
    info "Kept previous Docker images for rollback (prune later anytime with: docker image prune -f)."
  fi
fi

# ------------------------------------------------------------------------------
# Final Summary
# ------------------------------------------------------------------------------
printf "\n${C_BOLD}${C_GREEN}====================================================${C_RESET}\n"
if [ "$UPDATE_MODE" = "true" ]; then
  printf "${C_BOLD}  BORIX update complete${C_RESET}\n"
else
  printf "${C_BOLD}  BORIX installation complete${C_RESET}\n"
fi
printf "${C_BOLD}${C_GREEN}====================================================${C_RESET}\n"
if [ -n "$BORIX_VERSION" ]; then
  printf "  Version        : %s\n" "$BORIX_VERSION"
fi
printf "  Install folder : %s\n" "$INSTALL_DIR"
printf "  Data folder    : %s\n" "$DATA_DIR"
printf "  BORIX URL      : %s\n" "$APP_URL"
printf "  Update helper  : %s\n" "$UPDATE_SCRIPT"
if [ "${#STARTED_SERVICES[@]}" -gt 0 ]; then
  printf "  Started        : %s\n" "${STARTED_SERVICES[*]}"
fi

if [ ! -x "$SOLOIST_BIN_PATH" ]; then
  printf "\n${C_AMBER}Spotify Soloist next step:${C_RESET}\n"
  printf "  1. Copy your Raspberry Pi (%s) Soloist binary to:\n" "$ARCH"
  printf "       %s\n" "$SOLOIST_BIN_PATH"
  printf "  2. Make it executable and start borix-soloist:\n"
  printf "       chmod +x %s\n" "$SOLOIST_BIN_PATH"
  printf "       cd %s && docker compose up -d borix-soloist\n" "$INSTALL_DIR"
elif [ -z "$SPOTIFY_SOLOIST_API_KEY" ]; then
  printf "\n${C_AMBER}Spotify Soloist note:${C_RESET}\n"
  printf "  Add SPOTIFY_SOLOIST_API_KEY to %s and run:\n" "$ENV_FILE"
  printf "    cd %s && docker compose up -d borix-soloist\n" "$INSTALL_DIR"
fi

if [ "$USE_HTTPS" = "false" ]; then
  printf "\n${C_DIM}Tip: To enable Cloudflare HTTPS later, set BORIX_DOMAIN and CLOUDFLARE_API_TOKEN in %s and run:${C_RESET}\n" "$ENV_FILE"
  printf "  cd %s && docker compose --profile https up -d\n" "$INSTALL_DIR"
fi

if [ "$UPDATE_MODE" != "true" ]; then
  printf "\n${C_DIM}Note: If Docker was newly installed, log out and back in once so '%s' can run docker without sudo.${C_RESET}\n" "$TARGET_USER"
fi
printf "\n"
