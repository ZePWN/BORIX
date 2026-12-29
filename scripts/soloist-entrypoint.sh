#!/usr/bin/env sh
set -eu

SOLOIST_BIN="${SOLOIST_BIN:-/usr/local/bin/soloist}"
DEVICE_NAME="${BORIX_DEVICE_NAME:-BORIX}"
WS_BIND="${SOLOIST_WS_BIND:-127.0.0.1:8080}"
AUDIO_DEVICE="${BORIX_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}"
CACHE_SIZE_MB="${SOLOIST_CACHE_SIZE_MB:-0}"

# Validate AUDIO_DEVICE against safe ALSA characters
case "$AUDIO_DEVICE" in
  *[!A-Za-z0-9_,:=.-]*)
    echo "[BORIX Soloist] Invalid BORIX_AUDIO_DEVICE value; falling back to default."
    AUDIO_DEVICE="default"
    ;;
esac

# Validate numeric CACHE_SIZE_MB
case "$CACHE_SIZE_MB" in
  ''|*[!0-9]*)
    CACHE_SIZE_MB="0"
    ;;
esac

if [ ! -x "$SOLOIST_BIN" ]; then
  echo "[BORIX Soloist] Binary not found or not executable at ${SOLOIST_BIN}."
  echo "[BORIX Soloist] Place the official Raspberry Pi (ARM64/ARMv7) Spotify Soloist binary at ./soloist/soloist and run: chmod +x ./soloist/soloist"
  sleep 60
  exit 1
fi

if [ -z "${SPOTIFY_SOLOIST_API_KEY:-}" ]; then
  echo "[BORIX Soloist] SPOTIFY_SOLOIST_API_KEY is not set in .env."
  echo "[BORIX Soloist] Set SPOTIFY_SOLOIST_API_KEY in your .env file and restart with: docker compose up -d"
  sleep 60
  exit 1
fi

# Ensure a writable HOME and cache directory when running as non-root UID without an /etc/passwd entry.
# When SOLOIST_CACHE_DIR points to a RAM tmpfs mount (e.g. /tmp/soloist-cache), next-track buffering stays in RAM.
CACHE_DIR="${SOLOIST_CACHE_DIR:-/data/cache}"
if mkdir -p "$CACHE_DIR" 2>/dev/null && [ -w "$CACHE_DIR" ]; then
  export HOME="/data"
  export XDG_CACHE_HOME="$CACHE_DIR"
else
  CACHE_DIR="/tmp/soloist-cache"
  mkdir -p "$CACHE_DIR"
  export HOME="/tmp"
  export XDG_CACHE_HOME="$CACHE_DIR"
fi

# Apply saved BORIX Spotify Crossfade preference (written by BORIX Back-Office -> Audio & Hardware)
upsert_soloist_pref() {
  pref_file="$1"
  enabled="$2"
  duration_ms="$3"
  tmp_file="${pref_file}.borix.tmp"
  if [ -f "$pref_file" ]; then
    grep -Ev '^(audio\.crossfade_v2|audio\.crossfade\.time_v2)=' "$pref_file" > "$tmp_file" 2>/dev/null || true
  else
    : > "$tmp_file"
  fi
  printf 'audio.crossfade_v2=%s\n' "$enabled" >> "$tmp_file"
  printf 'audio.crossfade.time_v2=%s\n' "$duration_ms" >> "$tmp_file"
  mv "$tmp_file" "$pref_file" 2>/dev/null || rm -f "$tmp_file"
}

CROSSFADE_SEC="${SOLOIST_CROSSFADE_SECONDS:-}"
if [ -z "$CROSSFADE_SEC" ] && [ -f "/data/.borix-crossfade" ]; then
  CROSSFADE_SEC="$(tr -dc '0-9' < /data/.borix-crossfade 2>/dev/null || true)"
fi

if [ -n "$CROSSFADE_SEC" ]; then
  case "$CROSSFADE_SEC" in
    *[!0-9]*) CROSSFADE_SEC="0" ;;
  esac
  if [ "$CROSSFADE_SEC" -gt 12 ]; then
    CROSSFADE_SEC="12"
  fi
  if [ "$CROSSFADE_SEC" -gt 0 ]; then
    CF_ENABLED="true"
    CF_MS=$((CROSSFADE_SEC * 1000))
    echo "[BORIX Soloist] Applying Spotify crossfade: ${CROSSFADE_SEC}s (${CF_MS}ms)"
  else
    CF_ENABLED="false"
    CF_MS="0"
    echo "[BORIX Soloist] Applying Spotify transitions: Pure Gapless (crossfade off)"
  fi
  upsert_soloist_pref "/data/prefs" "$CF_ENABLED" "$CF_MS"
  if [ -d "/data/Users" ]; then
    for user_dir in /data/Users/*; do
      if [ -d "$user_dir" ] && [ -w "$user_dir" ]; then
        upsert_soloist_pref "${user_dir}/prefs" "$CF_ENABLED" "$CF_MS"
      fi
    done
  fi
fi

RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
HOST_PW_SOCK="${RUNTIME_DIR}/pipewire-0"
HOST_PA_SOCK="${RUNTIME_DIR}/pulse/native"

if [ -S "$HOST_PW_SOCK" ] || [ -S "$HOST_PA_SOCK" ]; then
  export XDG_RUNTIME_DIR="$RUNTIME_DIR"
  if [ -S "$HOST_PA_SOCK" ]; then
    export PULSE_SERVER="unix:${HOST_PA_SOCK}"
  fi
  echo "[BORIX Soloist] Using host PipeWire/PulseAudio runtime at ${RUNTIME_DIR}"
  if [ -S "$HOST_PA_SOCK" ]; then
    pactl set-sink-mute @DEFAULT_SINK@ 0 2>/dev/null || true
    echo "[BORIX Soloist] Host audio sinks:"
    pactl list short sinks 2>&1 || true
  fi
elif command -v pulseaudio >/dev/null 2>&1; then
  # Optional fallback for headless ALSA-only Pis when pulseaudio is installed in the image.
  # Note: module-suspend-on-idle is intentionally omitted to prevent track-to-track gaps.
  echo "[BORIX Soloist] No host PipeWire/PulseAudio socket found at ${RUNTIME_DIR}."
  echo "[BORIX Soloist] Starting container-local PulseAudio bridge -> ALSA (${AUDIO_DEVICE})..."

  export HOME="/tmp"
  export XDG_RUNTIME_DIR="/tmp/pulse-runtime"
  export PULSE_RUNTIME_PATH="/tmp/pulse-runtime"
  export PULSE_STATE_PATH="/tmp/pulse-state"
  export PULSE_CONFIG_PATH="/tmp/pulse-config"
  mkdir -p "$XDG_RUNTIME_DIR" "$PULSE_STATE_PATH" "$PULSE_CONFIG_PATH"
  chmod 700 "$XDG_RUNTIME_DIR"

  PULSE_SOCK="/tmp/borix-pulse.sock"
  rm -f "$PULSE_SOCK"

  cat > /tmp/borix-pulse.pa <<EOF
.nofail
load-module module-native-protocol-unix socket=${PULSE_SOCK} auth-anonymous=1
load-module module-alsa-sink device=${AUDIO_DEVICE} sink_name=borix_out tsched=0
set-default-sink borix_out
EOF

  pulseaudio --daemonize=yes --exit-idle-time=-1 --disallow-exit --log-target=stderr -n -F /tmp/borix-pulse.pa || true
  export PULSE_SERVER="unix:${PULSE_SOCK}"

  WAIT_COUNT=0
  while [ ! -S "$PULSE_SOCK" ] && [ "$WAIT_COUNT" -lt 30 ]; do
    sleep 0.1
    WAIT_COUNT=$((WAIT_COUNT + 1))
  done

  if [ -S "$PULSE_SOCK" ]; then
    SINKS="$(pactl list short sinks 2>/dev/null || true)"
    if [ -z "$SINKS" ]; then
      pactl load-module module-alsa-sink device=default sink_name=borix_out tsched=0 2>/dev/null || \
        pactl load-module module-detect 2>/dev/null || true
    fi
    pactl set-sink-mute @DEFAULT_SINK@ 0 2>/dev/null || true
    pactl set-sink-volume @DEFAULT_SINK@ 100% 2>/dev/null || true
    echo "[BORIX Soloist] Fallback PulseAudio sinks:"
    pactl list short sinks 2>&1 || true
  fi
else
  echo "[BORIX Soloist] WARNING: No host PipeWire/PulseAudio socket found at ${RUNTIME_DIR}."
  echo "[BORIX Soloist] Ensure PipeWire is installed and running on the Raspberry Pi:"
  echo "[BORIX Soloist]   sudo apt install -y pipewire pipewire-pulse pipewire-alsa wireplumber"
  echo "[BORIX Soloist]   sudo loginctl enable-linger \"\$USER\" && systemctl --user enable --now pipewire pipewire-pulse wireplumber"
fi

# Build Soloist CLI args (apply --cache-size when >= 100 MB per Soloist minimum)
set -- \
  --device-name "$DEVICE_NAME" \
  --api-key "$SPOTIFY_SOLOIST_API_KEY" \
  --ws "$WS_BIND" \
  --cache-dir "$CACHE_DIR" \
  -D /data

if [ "$CACHE_SIZE_MB" -ge 100 ]; then
  set -- "$@" --cache-size "$CACHE_SIZE_MB"
  echo "[BORIX Soloist] Starting Spotify Soloist as '${DEVICE_NAME}' on ws://${WS_BIND} (uid: $(id -u), cache: ${CACHE_DIR}, cap: ${CACHE_SIZE_MB}MB, pulse: ${PULSE_SERVER:-pipewire})"
else
  echo "[BORIX Soloist] Starting Spotify Soloist as '${DEVICE_NAME}' on ws://${WS_BIND} (uid: $(id -u), cache: ${CACHE_DIR}, pulse: ${PULSE_SERVER:-pipewire})"
fi

exec "$SOLOIST_BIN" "$@"
