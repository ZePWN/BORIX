#!/usr/bin/env sh
set -eu

SOLOIST_BIN="${SOLOIST_BIN:-/usr/local/bin/soloist}"
DEVICE_NAME="${BORIX_DEVICE_NAME:-BORIX}"
WS_BIND="${SOLOIST_WS_BIND:-127.0.0.1:8080}"
AUDIO_DEVICE="${BORIX_AUDIO_DEVICE:-plughw:CARD=Headphones,DEV=0}"

# Validate AUDIO_DEVICE against safe ALSA characters before writing asound.conf
case "$AUDIO_DEVICE" in
  *[!A-Za-z0-9_,:=.-]*)
    echo "[BORIX Soloist] Invalid BORIX_AUDIO_DEVICE value; falling back to default."
    AUDIO_DEVICE="default"
    ;;
esac

# Route default ALSA output to the configured Raspberry Pi 3.5mm aux jack or USB DAC
if [ -n "$AUDIO_DEVICE" ] && [ "$AUDIO_DEVICE" != "default" ]; then
  ALSA_CARD="$(printf '%s' "$AUDIO_DEVICE" | sed -n 's/.*CARD=\([A-Za-z0-9_.-]*\).*/\1/p')"
  {
    printf 'pcm.!default {\n  type plug\n  slave.pcm "%s"\n}\n' "$AUDIO_DEVICE"
    if [ -n "$ALSA_CARD" ]; then
      printf 'ctl.!default {\n  type hw\n  card %s\n}\n' "$ALSA_CARD"
    fi
  } > /etc/asound.conf
fi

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

echo "[BORIX Soloist] Starting Spotify Soloist as '${DEVICE_NAME}' on ws://${WS_BIND} (audio: ${AUDIO_DEVICE})"
exec "$SOLOIST_BIN" \
  --device-name "$DEVICE_NAME" \
  --api-key "$SPOTIFY_SOLOIST_API_KEY" \
  --ws "$WS_BIND" \
  -D /data
