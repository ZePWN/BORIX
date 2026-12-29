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
#   --fresh               Ignore any saved setup checkpoint and start from the beginning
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
FRESH_INSTALL="false"
RESUME_ACTIVE="false"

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
skip()    { printf "${C_DIM}[SKIP ]${C_RESET} %s\n" "$*"; }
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
    --fresh)
      FRESH_INSTALL="true"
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
      sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'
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
STATE_FILE="${TARGET_HOME}/.borix-install-state"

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

# Safely read a KEY=VALUE entry from an existing .env or checkpoint without sourcing arbitrary code
read_env_val() {
  local file="$1"
  local key="$2"
  local line=""
  [ -f "$file" ] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  line="${line#*=}"
  # Strip optional surrounding double or single quotes and unescape standard sequences
  if [ "${line#\"}" != "$line" ] && [ "${line%\"}" != "$line" ]; then
    line="${line#\"}"
    line="${line%\"}"
    line="${line//\\\"/\"}"
    line="${line//\\\$/\$}"
    line="${line//\\\\/\\}"
  else
    line="${line#\'}"
    line="${line%\'}"
  fi
  printf '%s' "$line"
}

# Escape value safely inside double-quoted .env / checkpoint entries
env_quote() {
  local val="$1"
  val="${val//\\/\\\\}"
  val="${val//\"/\\\"}"
  val="${val//\$/\\\$}"
  printf '"%s"' "$val"
}

# ------------------------------------------------------------------------------
# Host PipeWire / WirePlumber Gapless Tuning & RAM-Aware Soloist Cache Helpers
# ------------------------------------------------------------------------------
detect_ram_total_mb() {
  local kb=""
  if [ -r /proc/meminfo ]; then
    kb="$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo 2>/dev/null || true)"
  fi
  case "$kb" in
    ''|*[!0-9]*) printf '0' ;;
    *) printf '%s' $((kb / 1024)) ;;
  esac
}

detect_ram_avail_mb() {
  local kb=""
  if [ -r /proc/meminfo ]; then
    kb="$(awk '/^MemAvailable:/ {print $2; exit}' /proc/meminfo 2>/dev/null || true)"
    if [ -z "$kb" ]; then
      kb="$(awk '/^MemFree:/ {print $2; exit}' /proc/meminfo 2>/dev/null || true)"
    fi
  fi
  case "$kb" in
    ''|*[!0-9]*) printf '0' ;;
    *) printf '%s' $((kb / 1024)) ;;
  esac
}

# Compute recommended Spotify Soloist RAM cache cap in MB (0 = use SD card cache).
# Args: <total_ram_mb> [available_ram_mb]
recommend_soloist_ram_cache_mb() {
  local total_mb="${1:-0}"
  local avail_mb="${2:-0}"
  local rec=0

  if [ "$total_mb" -le 1024 ]; then
    rec=0
  elif [ "$total_mb" -le 2560 ]; then
    rec=128
  elif [ "$total_mb" -le 5120 ]; then
    rec=256
  else
    rec=512
  fi

  # Ensure recommendation never exceeds half of currently available RAM
  if [ "$rec" -gt 0 ] && [ "$avail_mb" -gt 0 ]; then
    local half_avail=$((avail_mb / 2))
    if [ "$half_avail" -lt 100 ]; then
      rec=0
    elif [ "$half_avail" -lt "$rec" ]; then
      rec="$half_avail"
    fi
  fi

  printf '%s' "$rec"
}

prompt_soloist_ram_cache_mb() {
  local existing_val="${1:-}"
  local total_mb avail_mb rec_mb default_val max_safe_mb reply=""

  total_mb="$(detect_ram_total_mb)"
  avail_mb="$(detect_ram_avail_mb)"
  rec_mb="$(recommend_soloist_ram_cache_mb "$total_mb" "$avail_mb")"

  case "$existing_val" in
    ''|*[!0-9]*) default_val="$rec_mb" ;;
    *) default_val="$existing_val" ;;
  esac

  if [ "$total_mb" -gt 0 ]; then
    max_safe_mb=$(( (total_mb * 35) / 100 ))
  else
    max_safe_mb=512
  fi

  if [ "$total_mb" -gt 0 ]; then
    if [ "$rec_mb" -ge 100 ]; then
      info "Detected Raspberry Pi RAM: ${total_mb} MB total (${avail_mb} MB available) — recommended Soloist RAM cache: ${rec_mb} MB." >&2
    else
      info "Detected Raspberry Pi RAM: ${total_mb} MB total (${avail_mb} MB available) — recommended Soloist cache: 0 MB (SD card, safest for <=1 GB Pis)." >&2
    fi
  fi

  if [ "$HAS_TTY" != "true" ]; then
    printf '%s' "$default_val"
    return 0
  fi

  while true; do
    reply="$(prompt_text "SOLOIST_RAM_CACHE_MB (0 = SD card, or >= 100 for RAM tmpfs)" "$default_val" "RAM cache eliminates SD card pauses between Spotify tracks. Enter 0 for SD card, or 100-${max_safe_mb} MB for RAM.")"
    reply="${reply:-$default_val}"

    case "$reply" in
      *[!0-9]*)
        warn "Please enter a whole number in MB (0 for SD card, or at least 100)." >&2
        continue
        ;;
    esac

    if [ "$reply" -eq 0 ]; then
      printf '0'
      return 0
    fi

    if [ "$reply" -lt 100 ]; then
      warn "Spotify Soloist requires --cache-size to be 0 (SD card) or at least 100 MB." >&2
      continue
    fi

    if [ "$max_safe_mb" -ge 100 ] && [ "$reply" -gt "$max_safe_mb" ]; then
      warn "${reply} MB exceeds 35% of detected RAM (${total_mb} MB total; safe ceiling ${max_safe_mb} MB)." >&2
      if ! prompt_yes_no "Use ${reply} MB RAM cache anyway?" "n"; then
        default_val="$max_safe_mb"
        continue
      fi
    fi

    printf '%s' "$reply"
    return 0
  done
}

configure_host_pipewire_gapless() {
  local pw_conf_dir="${TARGET_HOME}/.config/pipewire/pipewire.conf.d"
  local wp_ver="" wp_major=0 wp_minor=0

  info "Applying PipeWire & WirePlumber gapless audio tuning (44.1 kHz clock + disable idle sink suspend)..."

  run_as_user mkdir -p "$pw_conf_dir"
  cat >"${pw_conf_dir}/51-borix-audio.conf" <<'EOF'
# BORIX — Align PipeWire default clock to Spotify's native 44.1 kHz sample rate
# Prevents sample-rate re-lock pauses between tracks while allowing 48 kHz streams
context.properties = {
    default.clock.rate          = 44100
    default.clock.allowed-rates = [ 44100 48000 ]
}
EOF

  if command -v wireplumber >/dev/null 2>&1; then
    wp_ver="$(wireplumber --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+' | head -n 1 || true)"
  fi
  if [ -n "$wp_ver" ]; then
    wp_major="${wp_ver%%.*}"
    wp_minor="${wp_ver#*.}"
  else
    # Default to WirePlumber 0.5 conf.d format when version cannot be probed
    wp_major=0
    wp_minor=5
  fi

  if [ "$wp_major" -gt 0 ] || [ "$wp_minor" -ge 5 ]; then
    local wp_conf_dir="${TARGET_HOME}/.config/wireplumber/wireplumber.conf.d"
    run_as_user mkdir -p "$wp_conf_dir"
    cat >"${wp_conf_dir}/51-borix-no-suspend.conf" <<'EOF'
# BORIX — Prevent WirePlumber from suspending ALSA sinks between tracks
monitor.alsa.rules = [
  {
    matches = [
      {
        node.name = "~alsa_output.*"
      }
    ]
    actions = {
      update-props = {
        session.suspend-timeout-seconds = 0
      }
    }
  }
]
EOF
    if [ "$(id -u)" -eq 0 ]; then
      chown -R "${HOST_UID}:${HOST_GID}" "${TARGET_HOME}/.config/wireplumber" 2>/dev/null || true
    fi
  else
    local wp_lua_dir="${TARGET_HOME}/.config/wireplumber/main.lua.d"
    run_as_user mkdir -p "$wp_lua_dir"
    cat >"${wp_lua_dir}/51-borix-no-suspend.lua" <<'EOF'
-- BORIX — Prevent WirePlumber 0.4 from suspending ALSA sinks between tracks
table.insert(alsa_monitor.rules, {
  matches = {
    {
      { "node.name", "matches", "alsa_output.*" },
    },
  },
  apply_properties = {
    ["session.suspend-timeout-seconds"] = 0,
  },
})
EOF
    if [ "$(id -u)" -eq 0 ]; then
      chown -R "${HOST_UID}:${HOST_GID}" "${TARGET_HOME}/.config/wireplumber" 2>/dev/null || true
    fi
  fi

  if [ "$(id -u)" -eq 0 ]; then
    chown -R "${HOST_UID}:${HOST_GID}" "${TARGET_HOME}/.config/pipewire" 2>/dev/null || true
  fi

  if command -v systemctl >/dev/null 2>&1; then
    run_as_user env XDG_RUNTIME_DIR="/run/user/${HOST_UID}" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${HOST_UID}/bus" \
      systemctl --user restart pipewire pipewire-pulse wireplumber >/dev/null 2>&1 || true
  fi

  success "Host PipeWire & WirePlumber tuned for gapless playback (WirePlumber ${wp_ver:-0.5+})."
}

# ------------------------------------------------------------------------------
# Resumable Setup Checkpoint Helpers (~/.borix-install-state, mode 0600)
# ------------------------------------------------------------------------------
state_get() {
  local key="$1"
  read_env_val "$STATE_FILE" "$key"
}

state_set() {
  local key="$1"
  local val="${2:-}"
  [ "$UPDATE_MODE" = "true" ] && return 0

  local tmp_state=""
  tmp_state="$(mktemp "${TARGET_HOME}/.borix-install-state.tmp.XXXXXX")"
  chmod 600 "$tmp_state"
  if [ -f "$STATE_FILE" ]; then
    grep -Ev "^[[:space:]]*${key}=" "$STATE_FILE" >"$tmp_state" || true
  fi
  printf '%s=%s\n' "$key" "$(env_quote "$val")" >>"$tmp_state"
  if [ "$(id -u)" -eq 0 ]; then
    chown "${HOST_UID}:${HOST_GID}" "$tmp_state"
  fi
  mv "$tmp_state" "$STATE_FILE"
  chmod 600 "$STATE_FILE"
}

state_clear() {
  rm -f "$STATE_FILE"
}

on_setup_failure() {
  local exit_code="$?"
  if [ "$UPDATE_MODE" != "true" ] && [ -f "$STATE_FILE" ]; then
    printf "\n" >&2
    warn "Setup did not finish (exit code ${exit_code})."
    warn "Your choices and progress are saved in ${STATE_FILE} (mode 0600)."
    info "Re-run install.sh anytime to resume where you left off, or pass --fresh to start over."
  fi
  exit "$exit_code"
}

# ------------------------------------------------------------------------------
# Bold Retro Hi-Fi FIGlet Header
# ------------------------------------------------------------------------------
print_banner() {
  local mode_label="Release Installer"
  if [ "$UPDATE_MODE" = "true" ]; then
    mode_label="Updater"
  fi

  printf "\n"
  printf "${C_DIM}  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n"
  printf "${C_BOLD}${C_AMBER}    ██████╗  ██████╗ ██████╗ ██╗██╗  ██╗${C_RESET}\n"
  printf "${C_BOLD}${C_AMBER}    ██╔══██╗██╔═══██╗██╔══██╗██║╚██╗██╔╝${C_RESET}\n"
  printf "${C_BOLD}${C_AMBER}    ██████╔╝██║   ██║██████╔╝██║ ╚███╔╝${C_RESET}\n"
  printf "${C_BOLD}${C_AMBER}    ██╔══██╗██║   ██║██╔══██╗██║ ██╔██╗${C_RESET}\n"
  printf "${C_BOLD}${C_AMBER}    ██████╔╝╚██████╔╝██║  ██║██║██╔╝ ██╗${C_RESET}\n"
  printf "${C_BOLD}${C_AMBER}    ╚═════╝  ╚═════╝ ╚═╝  ╚═╝╚═╝╚═╝  ╚═╝${C_RESET}\n"
  printf "${C_BOLD}    Raspberry Pi Network Radio & Spotify Connect Receiver${C_RESET}\n"
  printf "${C_DIM}  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C_RESET}\n"
  printf "${C_DIM}    Mode: %s  |  User: %s (%s:%s)  |  Arch: %s  |  IP: %s${C_RESET}\n\n" \
    "$mode_label" "$TARGET_USER" "$HOST_UID" "$HOST_GID" "$ARCH" "$LAN_IP"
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

print_banner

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

  # Check for an interrupted previous setup checkpoint
  if [ "$FRESH_INSTALL" = "true" ]; then
    if [ -f "$STATE_FILE" ]; then
      state_clear
      info "Cleared previous setup checkpoint (--fresh)."
    fi
  elif [ -f "$STATE_FILE" ]; then
    COMPLETED_SUMMARY=()
    [ "$(state_get STEP_HOST_PACKAGES)" = "done" ] && COMPLETED_SUMMARY+=("Host packages")
    [ "$(state_get STEP_DOCKER)" = "done" ]        && COMPLETED_SUMMARY+=("Docker")
    [ "$(state_get STEP_DIRS)" = "done" ]          && COMPLETED_SUMMARY+=("Directories")
    [ "$(state_get STEP_CONFIG)" = "done" ]        && COMPLETED_SUMMARY+=("Configuration")
    [ "$(state_get STEP_BORIX_IMAGE)" = "done" ]   && COMPLETED_SUMMARY+=("BORIX image")
    [ "$(state_get STEP_SOLOIST_IMAGE)" = "done" ] && COMPLETED_SUMMARY+=("Soloist image")

    warn "Found an unfinished BORIX setup checkpoint (${STATE_FILE})."
    if [ "${#COMPLETED_SUMMARY[@]}" -gt 0 ]; then
      info "Completed steps: $(IFS=', '; printf '%s' "${COMPLETED_SUMMARY[*]}")"
    else
      info "Saved partial choices from your previous attempt."
    fi

    if prompt_yes_no "Resume setup from where you left off?" "y"; then
      RESUME_ACTIVE="true"
      success "Resuming previous setup."
    else
      state_clear
      info "Cleared saved checkpoint. Starting fresh."
    fi
  fi

  # Install failure/interrupt hint trap so any mid-run error clearly notes resume support
  trap 'on_setup_failure' ERR INT TERM

  # ----------------------------------------------------------------------------
  # Step 1: Install Required Host System Packages & Configure PipeWire Audio
  # ----------------------------------------------------------------------------
  if [ "$RESUME_ACTIVE" = "true" ] && [ "$(state_get STEP_HOST_PACKAGES)" = "done" ]; then
    section "1/6 Host packages and PipeWire audio stack"
    skip "Already completed in previous run."
  else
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

    configure_host_pipewire_gapless

    state_set STEP_HOST_PACKAGES "done"
    success "Host packages and audio stack configured."
  fi

  # ----------------------------------------------------------------------------
  # Step 2: Install Docker Engine & Docker Compose v2
  # ----------------------------------------------------------------------------
  if [ "$RESUME_ACTIVE" = "true" ] && [ "$(state_get STEP_DOCKER)" = "done" ] && command -v docker >/dev/null 2>&1 && run_docker compose version >/dev/null 2>&1; then
    section "2/6 Docker Engine and Docker Compose"
    skip "Already verified in previous run: $(docker --version)"
  else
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

    state_set STEP_DOCKER "done"
    success "Docker Compose ready: $(run_docker compose version)"
  fi

  # ----------------------------------------------------------------------------
  # Step 3: Create Self-Contained Install & Persistent Data Folders
  # ----------------------------------------------------------------------------
  if [ "$RESUME_ACTIVE" = "true" ] && [ "$(state_get STEP_DIRS)" = "done" ]; then
    section "3/6 Preparing BORIX directories"
    SAVED_INSTALL_DIR="$(state_get INSTALL_DIR)"
    SAVED_STATE_DATA_DIR="$(state_get DATA_DIR)"
    if [ -z "$CLI_DIR" ] && [ -n "$SAVED_INSTALL_DIR" ]; then
      INSTALL_DIR="$SAVED_INSTALL_DIR"
    fi
    if [ -z "$CLI_DATA_DIR" ] && [ -n "$SAVED_STATE_DATA_DIR" ]; then
      DATA_DIR="$SAVED_STATE_DATA_DIR"
    fi
    skip "Using saved directories: ${INSTALL_DIR} & ${DATA_DIR}"
  else
    section "3/6 Preparing BORIX directories"

    SAVED_INSTALL_DIR="$(state_get INSTALL_DIR)"
    SAVED_STATE_DATA_DIR="$(state_get DATA_DIR)"
    if [ "$RESUME_ACTIVE" = "true" ] && [ -z "$CLI_DIR" ] && [ -n "$SAVED_INSTALL_DIR" ]; then
      INSTALL_DIR="$SAVED_INSTALL_DIR"
    fi
    if [ "$RESUME_ACTIVE" = "true" ] && [ -z "$CLI_DATA_DIR" ] && [ -n "$SAVED_STATE_DATA_DIR" ]; then
      DATA_DIR="$SAVED_STATE_DATA_DIR"
    fi

    if [ -z "$CLI_DIR" ] && [ "$HAS_TTY" = "true" ]; then
      INSTALL_DIR="$(prompt_text "Install directory" "$INSTALL_DIR" "Self-contained folder for docker-compose.yml, .env, Caddyfile, and soloist/")"
    fi
    state_set INSTALL_DIR "$INSTALL_DIR"

    if [ -z "$CLI_DATA_DIR" ] && [ "$HAS_TTY" = "true" ]; then
      DATA_DIR="$(prompt_text "Persistent data directory" "$DATA_DIR" "Stores BORIX config, stations, encrypted Spotify OAuth, 2FA, and Soloist cache.")"
    fi
    state_set DATA_DIR "$DATA_DIR"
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
  state_set INSTALL_DIR "$INSTALL_DIR"
  state_set DATA_DIR "$DATA_DIR"
  state_set STEP_DIRS "done"
  if [ "$RESUME_ACTIVE" != "true" ]; then
    success "Created ${INSTALL_DIR} and ${DATA_DIR} (owned by ${TARGET_USER})."
  fi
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
EXISTING_RAM_CACHE_MB="$(read_env_val "$ENV_FILE" SOLOIST_RAM_CACHE_MB)"

PORT="${EXISTING_PORT:-3000}"
DEVICE_NAME="${EXISTING_DEVICE_NAME:-BORIX}"

if [ "$UPDATE_MODE" = "true" ]; then
  section "1/3 Preserving existing BORIX configuration & refreshing audio tuning (${ENV_FILE})"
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
  case "$EXISTING_RAM_CACHE_MB" in
    ''|*[!0-9]*)
      SOLOIST_RAM_CACHE_MB="$(recommend_soloist_ram_cache_mb "$(detect_ram_total_mb)" "$(detect_ram_avail_mb)")"
      info "Auto-sized Soloist RAM cache from Raspberry Pi memory: ${SOLOIST_RAM_CACHE_MB} MB."
      ;;
    *)
      SOLOIST_RAM_CACHE_MB="$EXISTING_RAM_CACHE_MB"
      ;;
  esac
  configure_host_pipewire_gapless
  success "Loaded existing settings (version: ${EXISTING_VERSION:-unknown}, HTTPS: ${USE_HTTPS}, Soloist RAM cache: ${SOLOIST_RAM_CACHE_MB} MB)."
elif [ "$RESUME_ACTIVE" = "true" ] && [ "$(state_get STEP_CONFIG)" = "done" ]; then
  section "4/6 Interactive BORIX configuration"
  BORIX_DOMAIN="$(state_get BORIX_DOMAIN)"
  CLOUDFLARE_API_TOKEN="$(state_get CLOUDFLARE_API_TOKEN)"
  USE_HTTPS="$(state_get USE_HTTPS)"
  [ "$USE_HTTPS" = "true" ] || USE_HTTPS="false"
  APP_URL="$(state_get APP_URL)"
  APP_URL="${APP_URL:-http://${LAN_IP}:${PORT}}"
  SPOTIFY_CLIENT_ID="$(state_get SPOTIFY_CLIENT_ID)"
  SPOTIFY_CLIENT_SECRET="$(state_get SPOTIFY_CLIENT_SECRET)"
  SPOTIFY_SOLOIST_API_KEY="$(state_get SPOTIFY_SOLOIST_API_KEY)"
  BORIX_AUDIO_DEVICE="$(state_get BORIX_AUDIO_DEVICE)"
  BORIX_AUDIO_DEVICE="${BORIX_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}"
  SOLOIST_RAM_CACHE_MB="$(state_get SOLOIST_RAM_CACHE_MB)"
  case "$SOLOIST_RAM_CACHE_MB" in
    ''|*[!0-9]*)
      SOLOIST_RAM_CACHE_MB="$(recommend_soloist_ram_cache_mb "$(detect_ram_total_mb)" "$(detect_ram_avail_mb)")"
      ;;
  esac
  BORIX_INTERNAL_TOKEN="$(state_get BORIX_INTERNAL_TOKEN)"
  if [ -z "$BORIX_INTERNAL_TOKEN" ]; then
    BORIX_INTERNAL_TOKEN="$(openssl rand -hex 24)"
  fi
  skip "Loaded saved configuration choices (APP_URL: ${APP_URL}, HTTPS: ${USE_HTTPS}, Soloist RAM cache: ${SOLOIST_RAM_CACHE_MB} MB)."
else
  section "4/6 Interactive BORIX configuration (press Enter to skip any optional item)"

  # Pre-fill from partial checkpoint if resuming mid-step, otherwise fall back to existing .env
  PRE_DOMAIN="$EXISTING_DOMAIN"
  PRE_CF_TOKEN="$EXISTING_CF_TOKEN"
  PRE_APP_URL="$EXISTING_APP_URL"
  PRE_SPOTIFY_ID="$EXISTING_SPOTIFY_CLIENT_ID"
  PRE_SPOTIFY_SECRET="$EXISTING_SPOTIFY_CLIENT_SECRET"
  PRE_SOLOIST_KEY="$EXISTING_SOLOIST_KEY"
  PRE_AUDIO_DEVICE="$EXISTING_AUDIO_DEVICE"
  PRE_INTERNAL_TOKEN="$EXISTING_INTERNAL_TOKEN"
  PRE_RAM_CACHE_MB="$EXISTING_RAM_CACHE_MB"

  if [ "$RESUME_ACTIVE" = "true" ]; then
    [ -n "$(state_get BORIX_DOMAIN)" ]            && PRE_DOMAIN="$(state_get BORIX_DOMAIN)"
    [ -n "$(state_get CLOUDFLARE_API_TOKEN)" ]    && PRE_CF_TOKEN="$(state_get CLOUDFLARE_API_TOKEN)"
    [ -n "$(state_get APP_URL)" ]                 && PRE_APP_URL="$(state_get APP_URL)"
    [ -n "$(state_get SPOTIFY_CLIENT_ID)" ]       && PRE_SPOTIFY_ID="$(state_get SPOTIFY_CLIENT_ID)"
    [ -n "$(state_get SPOTIFY_CLIENT_SECRET)" ]   && PRE_SPOTIFY_SECRET="$(state_get SPOTIFY_CLIENT_SECRET)"
    [ -n "$(state_get SPOTIFY_SOLOIST_API_KEY)" ] && PRE_SOLOIST_KEY="$(state_get SPOTIFY_SOLOIST_API_KEY)"
    [ -n "$(state_get BORIX_AUDIO_DEVICE)" ]      && PRE_AUDIO_DEVICE="$(state_get BORIX_AUDIO_DEVICE)"
    [ -n "$(state_get BORIX_INTERNAL_TOKEN)" ]    && PRE_INTERNAL_TOKEN="$(state_get BORIX_INTERNAL_TOKEN)"
    [ -n "$(state_get SOLOIST_RAM_CACHE_MB)" ]    && PRE_RAM_CACHE_MB="$(state_get SOLOIST_RAM_CACHE_MB)"
  fi

  # Optional Cloudflare HTTPS
  BORIX_DOMAIN=""
  CLOUDFLARE_API_TOKEN=""
  USE_HTTPS="false"

  default_https="n"
  if [ -n "$PRE_DOMAIN" ] && [ -n "$PRE_CF_TOKEN" ]; then
    default_https="y"
  fi

  printf "\n"
  if prompt_yes_no "Configure Cloudflare HTTPS reverse proxy (Caddy + DNS-01 TLS)?" "$default_https"; then
    BORIX_DOMAIN="$(prompt_text "BORIX_DOMAIN (e.g. radio.example.com)" "$PRE_DOMAIN")"
    state_set BORIX_DOMAIN "$BORIX_DOMAIN"
    CLOUDFLARE_API_TOKEN="$(prompt_secret "CLOUDFLARE_API_TOKEN (Zone:Read + DNS:Edit)" "$PRE_CF_TOKEN")"
    state_set CLOUDFLARE_API_TOKEN "$CLOUDFLARE_API_TOKEN"
    if [ -n "$BORIX_DOMAIN" ] && [ -n "$CLOUDFLARE_API_TOKEN" ]; then
      USE_HTTPS="true"
    else
      warn "Either domain or Cloudflare token was skipped — Caddy HTTPS will not be started automatically."
    fi
  else
    state_set BORIX_DOMAIN ""
    state_set CLOUDFLARE_API_TOKEN ""
  fi
  state_set USE_HTTPS "$USE_HTTPS"

  # APP_URL (auto-suggest https://domain if HTTPS enabled, otherwise http://pi-ip:3000)
  SUGGESTED_APP_URL="$PRE_APP_URL"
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
  state_set APP_URL "$APP_URL"

  # Spotify Web API Keys (OAuth for browsing/playing playlists)
  printf "\n"
  SPOTIFY_CLIENT_ID="$(prompt_text "SPOTIFY_CLIENT_ID" "$PRE_SPOTIFY_ID" "From developer.spotify.com/dashboard — optional, skip if you only use Radio.")"
  state_set SPOTIFY_CLIENT_ID "$SPOTIFY_CLIENT_ID"
  SPOTIFY_CLIENT_SECRET="$(prompt_secret "SPOTIFY_CLIENT_SECRET" "$PRE_SPOTIFY_SECRET")"
  state_set SPOTIFY_CLIENT_SECRET "$SPOTIFY_CLIENT_SECRET"

  # Spotify Soloist API Key
  printf "\n"
  SPOTIFY_SOLOIST_API_KEY="$(prompt_secret "SPOTIFY_SOLOIST_API_KEY" "$PRE_SOLOIST_KEY" "Spotify Soloist developer API key — optional, skip if not using Soloist yet.")"
  state_set SPOTIFY_SOLOIST_API_KEY "$SPOTIFY_SOLOIST_API_KEY"

  # Optional Audio Device Selection
  printf "\n"
  DEFAULT_AUDIO="${PRE_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}"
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
  state_set BORIX_AUDIO_DEVICE "$BORIX_AUDIO_DEVICE"

  # RAM-aware Spotify Soloist Audio Cache Cap (with user override)
  printf "\n"
  SOLOIST_RAM_CACHE_MB="$(prompt_soloist_ram_cache_mb "$PRE_RAM_CACHE_MB")"
  state_set SOLOIST_RAM_CACHE_MB "$SOLOIST_RAM_CACHE_MB"

  # Auto-generate internal bridge token on fresh install
  if [ -n "$PRE_INTERNAL_TOKEN" ] && [ "$PRE_INTERNAL_TOKEN" != "change-me-local-spotify-bridge-token" ]; then
    BORIX_INTERNAL_TOKEN="$PRE_INTERNAL_TOKEN"
  else
    BORIX_INTERNAL_TOKEN="$(openssl rand -hex 24)"
  fi
  state_set BORIX_INTERNAL_TOKEN "$BORIX_INTERNAL_TOKEN"
  state_set STEP_CONFIG "done"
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

if [ "$RESUME_ACTIVE" = "true" ]; then
  [ -n "$(state_get BORIX_VERSION)" ]       && BORIX_VERSION="$(state_get BORIX_VERSION)"
  [ -n "$(state_get BORIX_IMAGE)" ]         && BORIX_IMAGE="$(state_get BORIX_IMAGE)"
  [ -n "$(state_get BORIX_SOLOIST_IMAGE)" ] && BORIX_SOLOIST_IMAGE="$(state_get BORIX_SOLOIST_IMAGE)"
fi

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

prompt_retry_action() {
  local context="$1"
  local allow_skip="${2:-true}"
  local reply=""

  if [ "$HAS_TTY" != "true" ]; then
    printf 'abort'
    return
  fi

  while true; do
    if [ "$allow_skip" = "true" ]; then
      printf "${C_AMBER}${C_BOLD}%s${C_RESET} — [R]etry, [s]kip, or [a]bort? [R/s/a]: " "$context" >"$TTY_IN"
    else
      printf "${C_AMBER}${C_BOLD}%s${C_RESET} — [R]etry or [a]bort? [R/a]: " "$context" >"$TTY_IN"
    fi
    IFS= read -r reply <"$TTY_IN" || reply="a"
    reply="$(printf '%s' "$reply" | tr '[:upper:]' '[:lower:]')"
    case "$reply" in
      ""|r|retry)
        printf 'retry'
        return
        ;;
      s|skip)
        if [ "$allow_skip" = "true" ]; then
          printf 'skip'
          return
        fi
        ;;
      a|abort|q|quit)
        printf 'abort'
        return
        ;;
    esac
  done
}

LAST_LOADED_IMAGE=""

# Downloads a release archive into SD-card storage (${INSTALL_DIR}/.tmp — NOT /tmp RAM tmpfs)
# and loads it into Docker, pausing for Retry/Skip/Abort on any failure.
# Returns 0 on success (sets LAST_LOADED_IMAGE), 2 if skipped by user, exits 1 on abort.
download_and_load_asset() {
  local asset_json="$1"
  local fallback_image="$2"
  local label="$3"

  local name dl_url size_bytes size_mb avail_mb tmp_dir tmp_file
  local curl_rc load_rc load_out loaded_img action use_resume

  name="$(printf '%s' "$asset_json" | jq -r '.name')"
  dl_url="$(printf '%s' "$asset_json" | jq -r '.browser_download_url')"
  size_bytes="$(printf '%s' "$asset_json" | jq -r '.size // 0')"
  size_mb=$(( (size_bytes + 1048575) / 1048576 ))

  # Store temporary archive on disk inside INSTALL_DIR (avoids Raspberry Pi /tmp RAM tmpfs limit)
  tmp_dir="${INSTALL_DIR}/.tmp"
  mkdir -p "$tmp_dir"
  tmp_file="${tmp_dir}/${name}.part"
  use_resume="true"

  while true; do
    avail_mb="$(df -Pm "$tmp_dir" 2>/dev/null | awk 'NR==2 {print $4}' || echo "")"
    if [ -n "$avail_mb" ] && [ "$size_mb" -gt 0 ] && [ "$avail_mb" -lt $((size_mb + 128)) ]; then
      warn "Low disk space in ${INSTALL_DIR}: ${avail_mb} MB free, archive is ${size_mb} MB (Docker also needs space to unpack)."
      warn "Tip: Free space in another terminal (e.g. 'docker system prune -af') before retrying."
    fi

    if [ "$size_mb" -gt 0 ]; then
      info "Downloading ${label} (${name}, ~${size_mb} MB) to ${tmp_dir} ..."
    else
      info "Downloading ${label} (${name}) to ${tmp_dir} ..."
    fi

    curl_rc=0
    if [ "$use_resume" = "true" ] && [ -f "$tmp_file" ]; then
      curl -fL --progress-bar --retry 3 --retry-delay 3 -C - -o "$tmp_file" "$dl_url" || curl_rc=$?
    else
      rm -f "$tmp_file"
      curl -fL --progress-bar --retry 3 --retry-delay 3 -o "$tmp_file" "$dl_url" || curl_rc=$?
    fi

    if [ "$curl_rc" -ne 0 ]; then
      err "Download failed for ${name} (curl exit code ${curl_rc})."
      if [ "$curl_rc" -eq 23 ]; then
        err "curl (23) means writing to disk failed (out of space or permission error in ${tmp_dir})."
        df -h "$tmp_dir" >&2 || true
      elif [ "$curl_rc" -eq 33 ] || [ "$curl_rc" -eq 22 ]; then
        # Range/resume or HTTP error — start fresh on next retry
        rm -f "$tmp_file"
      fi

      action="$(prompt_retry_action "Download failed for ${label}" "true")"
      case "$action" in
        retry)
          # If a resumed attempt failed, fall back to a clean download next try
          if [ "$curl_rc" -eq 33 ] || [ "$curl_rc" -eq 22 ]; then
            use_resume="false"
          else
            use_resume="true"
          fi
          continue
          ;;
        skip)
          rm -f "$tmp_file"
          rmdir "$tmp_dir" 2>/dev/null || true
          warn "Skipped ${label} at your request."
          return 2
          ;;
        *)
          rm -f "$tmp_file"
          rmdir "$tmp_dir" 2>/dev/null || true
          err "Aborting setup due to download failure."
          return 1
          ;;
      esac
    fi

    info "Loading ${name} into Docker (this may take a minute on a Raspberry Pi)..."
    load_rc=0
    load_out=""
    load_out="$(run_docker load -i "$tmp_file" 2>&1)" || load_rc=$?
    printf '%s\n' "$load_out"

    if [ "$load_rc" -ne 0 ]; then
      err "docker load failed for ${name} (exit code ${load_rc})."
      rm -f "$tmp_file"
      use_resume="false"
      action="$(prompt_retry_action "Failed to load ${label} into Docker" "true")"
      case "$action" in
        retry)
          continue
          ;;
        skip)
          rmdir "$tmp_dir" 2>/dev/null || true
          warn "Skipped ${label} at your request."
          return 2
          ;;
        *)
          rmdir "$tmp_dir" 2>/dev/null || true
          err "Aborting setup due to docker load failure."
          return 1
          ;;
      esac
    fi

    # Remove downloaded tarball immediately to free SD card space before next image
    rm -f "$tmp_file"
    rmdir "$tmp_dir" 2>/dev/null || true

    loaded_img="$(printf '%s\n' "$load_out" | awk -F'Loaded image: ' '/Loaded image: /{print $2}' | tail -n 1 | tr -d '\r')"
    if [ -n "$loaded_img" ]; then
      LAST_LOADED_IMAGE="$loaded_img"
    else
      LAST_LOADED_IMAGE="$fallback_image"
    fi
    return 0
  done
}

RESOLVED_TAG=""
if [ "$SKIP_DOWNLOAD" = "true" ]; then
  warn "Skipping GitHub Release image download (--skip-download)."
else
  RELEASE_JSON=""
  while true; do
    info "Fetching release '${RELEASE_TAG}' from https://github.com/${GITHUB_REPO}..."
    if RELEASE_JSON="$(fetch_release_json "$GITHUB_REPO" "$RELEASE_TAG" 2>/dev/null)" && [ -n "$RELEASE_JSON" ]; then
      break
    fi

    err "Could not fetch release '${RELEASE_TAG}' from https://github.com/${GITHUB_REPO}/releases."
    if [ "$UPDATE_MODE" = "true" ]; then
      action="$(prompt_retry_action "Failed to reach GitHub Releases" "false")"
    else
      action="$(prompt_retry_action "Failed to reach GitHub Releases" "true")"
    fi
    case "$action" in
      retry) continue ;;
      skip)
        warn "Skipping GitHub Release download. You can load images manually later with: docker load -i <file>.tar.gz"
        RELEASE_JSON=""
        break
        ;;
      *)
        err "Aborting because release metadata could not be downloaded."
        exit 1
        ;;
    esac
  done

  if [ -n "$RELEASE_JSON" ]; then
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

    if [ "$RESUME_ACTIVE" = "true" ] && [ "$(state_get STEP_BORIX_IMAGE)" = "done" ] && run_docker image inspect "$BORIX_IMAGE" >/dev/null 2>&1; then
      skip "BORIX image already loaded in previous run (${BORIX_IMAGE})."
    else
      BORIX_ASSET="$(find_matching_asset "$RELEASE_JSON" "borix" "$ARCH" || true)"
      if [ -n "$BORIX_ASSET" ]; then
        dl_rc=0
        download_and_load_asset "$BORIX_ASSET" "$BORIX_IMAGE" "BORIX app image" || dl_rc=$?
        if [ "$dl_rc" -eq 0 ]; then
          BORIX_IMAGE="$LAST_LOADED_IMAGE"
          state_set BORIX_IMAGE "$BORIX_IMAGE"
          [ -n "$RESOLVED_TAG" ] && state_set BORIX_VERSION "$RESOLVED_TAG"
          state_set STEP_BORIX_IMAGE "done"
          success "Loaded BORIX image: ${BORIX_IMAGE}"
        elif [ "$dl_rc" -ne 2 ]; then
          exit 1
        fi
      else
        warn "No matching BORIX .tar/.tar.gz asset found in release ${RESOLVED_TAG:-unknown} (expected filename containing 'borix')."
      fi
    fi

    if [ "$RESUME_ACTIVE" = "true" ] && [ "$(state_get STEP_SOLOIST_IMAGE)" = "done" ] && run_docker image inspect "$BORIX_SOLOIST_IMAGE" >/dev/null 2>&1; then
      skip "Soloist image already loaded in previous run (${BORIX_SOLOIST_IMAGE})."
    else
      SOLOIST_ASSET="$(find_matching_asset "$RELEASE_JSON" "soloist" "$ARCH" || true)"
      if [ -n "$SOLOIST_ASSET" ]; then
        dl_rc=0
        download_and_load_asset "$SOLOIST_ASSET" "$BORIX_SOLOIST_IMAGE" "BORIX Soloist image" || dl_rc=$?
        if [ "$dl_rc" -eq 0 ]; then
          BORIX_SOLOIST_IMAGE="$LAST_LOADED_IMAGE"
          state_set BORIX_SOLOIST_IMAGE "$BORIX_SOLOIST_IMAGE"
          state_set STEP_SOLOIST_IMAGE "done"
          success "Loaded Soloist image: ${BORIX_SOLOIST_IMAGE}"
        elif [ "$dl_rc" -ne 2 ]; then
          exit 1
        fi
      else
        warn "No matching Soloist .tar/.tar.gz asset found in release ${RESOLVED_TAG:-unknown} (expected filename containing 'soloist')."
      fi
    fi

    if [ -n "$RESOLVED_TAG" ]; then
      BORIX_VERSION="$RESOLVED_TAG"
    fi

    if [ "$UPDATE_MODE" = "true" ] && [ "$USE_HTTPS" = "true" ]; then
      info "Pulling latest Caddy Cloudflare image..."
      run_docker pull ghcr.io/caddybuilds/caddy-cloudflare:alpine || warn "Could not pull latest Caddy image; keeping current cached image."
    fi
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

# Determine Soloist cache path & optional RAM tmpfs mount based on SOLOIST_RAM_CACHE_MB
case "${SOLOIST_RAM_CACHE_MB:-0}" in
  ''|*[!0-9]*) SOLOIST_RAM_CACHE_MB=0 ;;
esac

if [ "$SOLOIST_RAM_CACHE_MB" -ge 100 ]; then
  SOLOIST_CACHE_DIR_CFG="/tmp/soloist-cache"
  SOLOIST_CACHE_SIZE_CFG="$SOLOIST_RAM_CACHE_MB"
  SOLOIST_TMPFS_SIZE_MB=$((SOLOIST_RAM_CACHE_MB + 32))
else
  SOLOIST_RAM_CACHE_MB=0
  SOLOIST_CACHE_DIR_CFG="/data/cache"
  SOLOIST_CACHE_SIZE_CFG="0"
  SOLOIST_TMPFS_SIZE_MB=0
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
SOLOIST_RAM_CACHE_MB=${SOLOIST_RAM_CACHE_MB}
SOLOIST_CACHE_DIR=$(env_quote "$SOLOIST_CACHE_DIR_CFG")
SOLOIST_CACHE_SIZE_MB=${SOLOIST_CACHE_SIZE_CFG}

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
      SOLOIST_CACHE_DIR: ${SOLOIST_CACHE_DIR:-/data/cache}
      SOLOIST_CACHE_SIZE_MB: ${SOLOIST_CACHE_SIZE_MB:-0}
      HOME: /data
      XDG_CACHE_HOME: ${SOLOIST_CACHE_DIR:-/data/cache}
      XDG_RUNTIME_DIR: /run/user/${HOST_UID:-1000}
      PULSE_SERVER: unix:/run/user/${HOST_UID:-1000}/pulse/native
    volumes:
      - ./soloist/soloist:/usr/local/bin/soloist:ro
      - ${BORIX_HOST_DATA_DIR:-../.borix-data}/soloist:/data
      - /run/user/${HOST_UID:-1000}:/run/user/${HOST_UID:-1000}
EOF

if [ "$SOLOIST_TMPFS_SIZE_MB" -ge 100 ]; then
  cat >>"$COMPOSE_FILE" <<EOF
    tmpfs:
      - /tmp/soloist-cache:rw,nosuid,nodev,size=${SOLOIST_TMPFS_SIZE_MB}m,uid=${HOST_UID},gid=${HOST_GID},mode=0755
EOF
fi

cat >>"$COMPOSE_FILE" <<'EOF'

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

  while true; do
    info "Starting containers: ${SERVICES_TO_START[*]}..."
    if run_docker "${COMPOSE_ARGS[@]}" up -d --remove-orphans "${SERVICES_TO_START[@]}"; then
      STARTED_SERVICES=("${SERVICES_TO_START[@]}")
      break
    fi
    err "Failed to start BORIX containers with docker compose."
    action="$(prompt_retry_action "Container startup failed" "false")"
    if [ "$action" = "retry" ]; then
      continue
    fi
    exit 1
  done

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

# Auto-delete temporary setup checkpoint file once installation succeeds
if [ "$UPDATE_MODE" != "true" ]; then
  trap - ERR INT TERM
  if [ -f "$STATE_FILE" ]; then
    state_clear
    info "Removed temporary setup checkpoint (${STATE_FILE})."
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
