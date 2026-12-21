#!/bin/sh
# BORIX Spotify Connect event bridge for librespot (--onevent)
# Notifies the co-located BORIX Express backend whenever Spotify connects,
# plays, pauses, changes tracks, adjusts volume, or disconnects.

set -eu

EVENT="${PLAYER_EVENT:-}"
if [ -z "$EVENT" ]; then
  exit 0
fi

PORT="${BORIX_PORT:-3000}"
TOKEN="${BORIX_INTERNAL_TOKEN:-}"
ENDPOINT="http://127.0.0.1:${PORT}/api/internal/spotify-event"

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/	/ /g' | tr '\n\r' '  '
}

ESC_EVENT="$(json_escape "$EVENT")"
ESC_TITLE="$(json_escape "${NAME:-}")"
ESC_ARTIST="$(json_escape "${ARTISTS:-}")"
ESC_ALBUM="$(json_escape "${ALBUM:-}")"
RAW_VOL="${VOLUME:-}"

case "$RAW_VOL" in
  ''|*[!0-9]*)
    PAYLOAD="{\"event\":\"${ESC_EVENT}\",\"title\":\"${ESC_TITLE}\",\"artist\":\"${ESC_ARTIST}\",\"album\":\"${ESC_ALBUM}\"}"
    ;;
  *)
    PAYLOAD="{\"event\":\"${ESC_EVENT}\",\"title\":\"${ESC_TITLE}\",\"artist\":\"${ESC_ARTIST}\",\"album\":\"${ESC_ALBUM}\",\"volume\":${RAW_VOL}}"
    ;;
esac

if command -v curl >/dev/null 2>&1; then
  curl -fsS -m 3 -X POST "$ENDPOINT" \
    -H "Content-Type: application/json" \
    -H "X-Borix-Token: ${TOKEN}" \
    -d "$PAYLOAD" >/dev/null 2>&1 || true
elif command -v wget >/dev/null 2>&1; then
  wget -q -T 3 -O /dev/null \
    --header="Content-Type: application/json" \
    --header="X-Borix-Token: ${TOKEN}" \
    --post-data="$PAYLOAD" \
    "$ENDPOINT" >/dev/null 2>&1 || true
fi
