# BORIX

**BORIX** is a self-hosted internet radio streamer, **Spotify Soloist** playlist player, and Spotify Connect receiver built to run in Docker on a Raspberry Pi. Control stations, Spotify playlists, playback, and master volume from any phone, tablet, or desktop on your home network through a warm analog radio & Alpine VFD spectrum web interface with full Light and Dark mode support.

---

## Features

- **Alpine-Inspired VFD Spectrum Head Unit**: Live 7-band vacuum fluorescent display (`SPECTRUM`, `PEAK`, `CALM` modes), album art, now-playing track info, tactile rotary master volume knob, and Light/Dark mode.
- **Radio Paradise Included by Default**: Pre-configured with all four official [Radio Paradise](https://radioparadise.com/) mixes (**Main Mix**, **Mellow Mix**, **Rock Mix**, and **Global Mix**), supporting both **320 kbps AAC** and **FLAC Lossless** streams with live track metadata.
- **Spotify Soloist & Playlist Playback**: Runs Spotify's headless **Spotify Soloist** engine over local WebSocket (`ws://127.0.0.1:8080`) so you can connect your Spotify account, browse your playlists, pin house playlists in **Back-Office**, and stream directly through the Raspberry Pi's **3.5mm aux jack** or **USB DAC**.
- **Automatic Source Handover**: Starting a Spotify playlist or casting to **BORIX** automatically pauses any active internet radio stream so ALSA hands off the 3.5mm aux output cleanly without device busy errors.
- **Admin PIN & User PIN Access Control**: Protect **Back-Office** with a hashed Admin PIN, and issue named **User PINs** that unlock playback while hiding **Back-Office** completely.
- **Multi-Client Live Sync**: Playback state, active track, Soloist status, and volume changes synchronize across all connected browsers via Server-Sent Events (SSE).

---

## Supported Hardware

**BORIX** supports both 32-bit (`linux/arm/v7`) and 64-bit (`linux/arm64`) Raspberry Pi OS:

| Device | Supported OS Architectures | Recommended Audio Outputs |
| --- | --- | --- |
| **Raspberry Pi 3B+** | Raspberry Pi OS 32-bit (`armv7`) or 64-bit (`arm64`) | 3.5mm Aux Jack, USB DAC |
| **Raspberry Pi 4 / 400** | Raspberry Pi OS 32-bit or 64-bit | 3.5mm Aux Jack, USB DAC |
| **Raspberry Pi 5** | Raspberry Pi OS 64-bit (`arm64`) | USB DAC / Hi-Fi HAT |
| **Raspberry Pi Zero 2W** | Raspberry Pi OS 32-bit or 64-bit | USB DAC (via OTG) / I2S DAC |

---

## Quick Start on Raspberry Pi (Docker Compose)

### 1. Install Docker & Docker Compose

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker,audio "$USER"
```

Log out and back in so the new `docker` and `audio` group memberships take effect.

### 2. Enable & Verify the Raspberry Pi 3.5mm Aux Jack

On Raspberry Pi 3B+ / 4, make sure the built-in 3.5mm headphone/aux jack is enabled:

```bash
sudo raspi-config
# Navigate to: System Options -> Audio -> Headphones (3.5mm jack)
```

Verify the ALSA card name:

```bash
aplay -l
```

If `aplay -l` shows `card 1: Headphones [bcm2835 Headphones], device 0`, the default **BORIX** aux device string is already configured for you:

```env
BORIX_AUDIO_DEVICE=plughw:CARD=Headphones,DEV=0
```

*(For an external USB DAC such as `card 2: DAC [USB Audio DAC]`, set `BORIX_AUDIO_DEVICE=plughw:CARD=DAC,DEV=0` or switch cards live inside **Back-Office → Audio Hardware**.)*

### 3. Add Your Spotify Soloist Binary & Credentials

1. Create a `./soloist` folder in the project root and place the official Linux ARM64 (or ARMv7) **Spotify Soloist** binary inside it:
   ```bash
   mkdir -p soloist
   cp /path/to/soloist ./soloist/soloist
   chmod +x ./soloist/soloist
   chmod +x scripts/soloist-entrypoint.sh scripts/spotify-event.sh
   ```
2. Copy `.env.example` to `.env` and fill in your values:
   ```bash
   cp .env.example .env
   ```
   ```env
   PORT=3000
   APP_URL=http://<your-raspberry-pi-ip>:3000
   BORIX_DEVICE_NAME=BORIX
   BORIX_AUDIO_DEVICE=plughw:CARD=Headphones,DEV=0
   BORIX_INTERNAL_TOKEN=replace-with-a-random-local-secret
   BORIX_ADMIN_PIN=

   # Spotify Soloist (plays playlists natively out the Raspberry Pi 3.5mm aux jack)
   SPOTIFY_SOLOIST_API_KEY=your-soloist-api-key
   SOLOIST_WS_URL=ws://127.0.0.1:8080

   # Spotify OAuth (lets users browse & play their Spotify playlists inside BORIX)
   SPOTIFY_CLIENT_ID=your-spotify-client-id
   SPOTIFY_CLIENT_SECRET=your-spotify-client-secret
   ```
3. In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), add your callback URL under **Redirect URIs**:
   ```text
   http://<your-raspberry-pi-ip>:3000/auth/callback
   ```

### 4. Build & Launch BORIX + Spotify Soloist

```bash
docker compose up -d --build
```

Check container status:

```bash
docker compose ps
```

Open **BORIX** from any device on your network:

```text
http://<your-raspberry-pi-ip>:3000
```

> **Optional `librespot` Fallback**: If you want to test Spotify Connect without a Spotify Soloist binary, you can run the included open-source `librespot` profile instead:
> ```bash
> docker compose --profile librespot up -d borix borix-spotify
> ```

---

## Using BORIX

### Playing Spotify Playlists via Spotify Soloist

1. Open the **Spotify** tab in the top navigation bar.
2. Click **Connect Spotify Account** to sign in via Spotify OAuth and browse your Spotify playlists directly inside **BORIX**.
3. Tap **Play** on any playlist (or paste a Spotify playlist URL/URI into the quick launcher). **BORIX** automatically pauses any active internet radio stream to free the 3.5mm aux jack and sends the playlist straight to **Spotify Soloist**.
4. You can also select **BORIX** from the Spotify app's **Devices** menu on any phone or laptop on the same LAN.

### Back-Office Management & PIN Security

1. Open **Back-Office** in the top navigation bar and create your **4–8 digit Admin PIN** on first run.
2. **Radio Stations**: Add `http://` or `https://` MP3, AAC, or FLAC streams, reorder stations, favorite presets, or restore Radio Paradise defaults.
3. **Spotify Playlists**: Pin shared house Spotify playlist URLs/URIs so anyone on the home network can play them in one tap from the **Spotify** tab.
4. **Audio Hardware**: Scan Raspberry Pi ALSA cards, switch between the **3.5mm Headphone Jack** and **USB DAC**, and configure startup and max safety volume limits.
5. **PIN Security**: Create named **User PINs** (e.g., *Family*, *Living Room*) that unlock the Tuner and Spotify tabs while keeping **Back-Office** completely hidden.

---

## Local Development (Without a Raspberry Pi)

**BORIX** automatically detects whether Raspberry Pi ALSA hardware (`/dev/snd`, `mpv`, `aplay`) and a local **Spotify Soloist** daemon are available. When running on a laptop or in a browser preview environment, **BORIX** seamlessly falls back to browser radio playback and lets you connect your Spotify account, manage playlists, and simulate Soloist handover directly in the UI.

```bash
npm install
npm run dev
```

Visit `http://localhost:3000`.

---

## Troubleshooting

- **Soloist shows Offline in BORIX**: Check `docker logs borix-soloist` to confirm `./soloist/soloist` is executable (`chmod +x ./soloist/soloist`) and `SPOTIFY_SOLOIST_API_KEY` is set in `.env`.
- **No sound on the 3.5mm Aux Jack**:
  - Run `sudo raspi-config` → **System Options** → **Audio** → select **Headphones** (3.5mm jack) and raise hardware volume with `alsamixer`.
  - Confirm `/dev/snd:/dev/snd` is mapped and no desktop PipeWire/PulseAudio process is exclusively holding the card. On Raspberry Pi OS Lite, ALSA has direct access by default.
  - Check `docker logs borix` and `docker logs borix-soloist` for exact ALSA device messages.
- **Spotify does not see BORIX in Devices**: Ensure `network_mode: host` remains enabled in `docker-compose.yml` so mDNS broadcasts reach your local network.
- **Resetting a forgotten Admin PIN**: Set `BORIX_ADMIN_PIN=1234` temporarily in `.env` and restart with `docker compose up -d`, or delete `adminPinHash` from `./data/borix-config.json`.
