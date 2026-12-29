# BORIX

**BORIX** is a self-hosted internet radio streamer, **Spotify Soloist** playlist player, and Spotify Connect receiver built to run in Docker on a Raspberry Pi. Control stations, Spotify playlists, playback, and master volume from any phone, tablet, or desktop on your home network through a warm analog radio & Alpine VFD spectrum web interface with full Light and Dark mode support.

---

## Features

- **Alpine-Inspired VFD Spectrum Head Unit**: Live 7-band vacuum fluorescent display (`SPECTRUM`, `PEAK`, `CALM` modes), album art, now-playing track info, tactile rotary master volume knob, and Light/Dark mode.
- **Radio Paradise Included by Default**: Pre-configured with all four official [Radio Paradise](https://radioparadise.com/) mixes (**Main Mix**, **Mellow Mix**, **Rock Mix**, and **Global Mix**), supporting both **320 kbps AAC** and **FLAC Lossless** streams with live track metadata.
- **Spotify Soloist & Playlist Playback**: Runs Spotify's headless **Spotify Soloist** engine over local WebSocket (`ws://127.0.0.1:8080`) so you can connect your Spotify account, browse your playlists, pin house playlists in **Back-Office**, and stream directly through the Raspberry Pi's **3.5mm aux jack** or **USB DAC**.
- **Automatic Source Handover**: Starting a Spotify playlist or casting to **BORIX** automatically pauses any active internet radio stream so ALSA hands off the 3.5mm aux output cleanly without device busy errors.
- **Admin Account, Authenticator 2FA & Trusted Devices**: Create an Admin account with TOTP 2FA (Google Authenticator, 1Password, Authy, Bitwarden). Once enabled, unrecognized devices see a **Read-Only Now Playing** display until an Admin approves them with 2FA; approved devices stay trusted for PIN-only login until revoked in **Back-Office**.
- **Installable PWA & Lock Screen Media Controls**: Add **BORIX** to your phone's home screen as a standalone Progressive Web App, and enable the optional **Lock Screen Remote** toggle in the Tuner to view track artwork and control playback from your lock screen while audio streams out the Raspberry Pi.
- **Caddy + Cloudflare DNS-01 HTTPS**: Includes an optional multi-arch `borix-caddy` Docker profile compiled with `github.com/caddy-dns/cloudflare` for automatic Let's Encrypt HTTPS certificates — even for LAN-only domains behind NAT.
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

## Quick Start from GitHub Releases (Recommended for Raspberry Pi)

Every push to `main`/`master` (or any `v*` tag) automatically triggers the GitHub Actions workflow (`.github/workflows/build-images.yml`), which cross-builds multi-architecture Docker images (`linux/arm64`, `linux/arm/v7`, `linux/amd64`) for **BORIX** and **BORIX Soloist**, pushes them to **GitHub Container Registry (GHCR)** (`ghcr.io/<owner>/borix` and `ghcr.io/<owner>/borix-soloist`), and publishes a new **GitHub Release** with prebuilt `.tar.gz` archives and `install.sh` — so your Raspberry Pi never has to build locally.

> **Manual export (optional)**: If you ever want to build and export release archives locally on your workstation instead of using GitHub Actions:
> ```bash
> # Example for 64-bit Raspberry Pi OS (use linux/arm/v7 for 32-bit Pi OS)
> docker buildx build --platform linux/arm64 -t borix:latest -f Dockerfile --load .
> docker save borix:latest | gzip > borix-arm64.tar.gz
>
> docker buildx build --platform linux/arm64 -t borix-soloist:latest -f Dockerfile.soloist --load .
> docker save borix-soloist:latest | gzip > borix-soloist-arm64.tar.gz
> ```
> You can also trigger a build manually anytime from **GitHub → Actions → Build & Publish BORIX Docker Images → Run workflow**.

### On your Raspberry Pi

```bash
curl -fsSL https://github.com/ZePWN/BORIX/releases/latest/download/install.sh | bash
```

The interactive installer installs Docker Engine + Compose v2, configures host PipeWire/ALSA audio + user lingering, creates user-owned directories (`~/borix` and `~/.borix-data`), prompts for `APP_URL`, Spotify/Soloist API keys, and optional Cloudflare HTTPS (all skippable), downloads and `docker load`s the matching architecture archives, generates a self-contained `docker-compose.yml`, `Caddyfile`, and `~/borix/update.sh` helper, and starts **BORIX**.

### Updating BORIX later

Run the generated helper script inside your install folder whenever you publish a new GitHub Release:

```bash
~/borix/update.sh
```

It preserves your existing `.env` and persistent data, fetches the latest release images, Compose config, Caddyfile, and update script, restarts **BORIX**, checks `/api/health`, and asks before pruning old Docker images. You can also target a specific tag with `~/borix/update.sh --tag v1.2.0` or force a reinstall with `--force`.

---

## Manual Build on Raspberry Pi (Docker Compose)

### 1. Install Docker & Docker Compose

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker,audio "$USER"
```

Log out and back in so the new `docker` and `audio` group memberships take effect.

### 2. Install PipeWire & Enable the Raspberry Pi 3.5mm Aux Jack

**Spotify Soloist** outputs audio natively through **PipeWire** (or PulseAudio). On **Raspberry Pi OS Lite**, install PipeWire and enable user lingering so the audio server starts automatically on boot even without an active desktop or SSH login:

```bash
sudo apt update && sudo apt install -y pipewire pipewire-pulse pipewire-alsa wireplumber
sudo loginctl enable-linger "$USER"
systemctl --user enable --now pipewire pipewire-pulse wireplumber
```

On Raspberry Pi 3B+ / 4, make sure the built-in 3.5mm headphone/aux jack is selected as the default output:

```bash
sudo raspi-config
# Navigate to: System Options -> Audio -> Headphones (3.5mm jack)
```

Verify that PipeWire sees your audio output sink:

```bash
wpctl status
```

*(Create the persistent data directories owned by your Pi user before starting Docker so they aren't auto-created as root: `mkdir -p ../.borix-data/soloist && chmod 700 ../.borix-data`. If your Pi user's UID is not `1000`, set `HOST_UID` and `HOST_GID` in `.env`.)*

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
   APP_URL=https://radio.example.com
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
   https://radio.example.com/auth/callback
   ```
   *(Or `http://<your-raspberry-pi-ip>:3000/auth/callback` if running HTTP-only on your LAN.)*

### 4. Build & Launch BORIX + Spotify Soloist

On lower-RAM Raspberry Pis (Pi 3B+, Zero 2W, 1–2 GB Pi 4), build services sequentially to avoid CPU/RAM spikes:

```bash
COMPOSE_PARALLEL_LIMIT=1 docker compose up -d --build
```

When updating later, only rebuild the service that changed (for example `docker compose up -d --build borix`).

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

## HTTPS with Caddy & Cloudflare DNS-01

Running **BORIX** over HTTPS enables full PWA installation, secure device-trust cookies, and safe remote control. Because **Caddy** uses the **Cloudflare DNS-01** challenge, it obtains valid Let's Encrypt certificates **without needing port 80 open to the public internet** — ideal for both remote domains and private LAN DNS records.

1. In Cloudflare (**My Profile → API Tokens → Create Token**), create a scoped token with:
   - **Zone → Zone → Read**
   - **Zone → DNS → Edit**
   - **Zone Resources → Include → Specific Zone → `<your-domain>`**
2. Set the HTTPS variables in `.env`:
   ```env
   APP_URL=https://radio.example.com
   BORIX_DOMAIN=radio.example.com
   CLOUDFLARE_API_TOKEN=your-scoped-cloudflare-api-token
   ```
3. Start **BORIX** with the `https` Docker Compose profile:
   ```bash
   COMPOSE_PARALLEL_LIMIT=1 docker compose --profile https up -d --build
   ```

> **Fast Raspberry Pi HTTPS**: `borix-caddy` uses the pre-built multi-arch `ghcr.io/caddybuilds/caddy-cloudflare:alpine` image (`linux/arm/v7`, `linux/arm64`, `linux/amd64`), so no local Go/`xcaddy` compilation is required on your Pi.

---

## Using BORIX

### Admin Account, 2FA & Trusted Devices

1. Open **Back-Office → Security & Devices** and create an **Admin Account** (username + password).
2. Click **Set Up Authenticator 2FA**, scan the QR code with Google Authenticator, 1Password, Authy, or Bitwarden, and confirm the 6-digit code. Save your **8 single-use recovery codes** in a password manager.
3. Enabling 2FA activates **Require 2FA device authorization** and automatically trusts your current Admin browser.
4. Any new or unrecognized phone, tablet, or computer opening **BORIX** sees a **Read-Only Now Playing** view until an Admin clicks **Authorize This Device** and enters the Admin password + 6-digit 2FA code.
5. Once authorized, that device can sign in using **PIN only** (Admin PIN or a named User PIN that hides **Back-Office**) and remains trusted until you click **Revoke** in **Back-Office → Security & Devices**.

### Installing BORIX as a PWA & Lock Screen Remote

- **Android / Desktop Chrome & Edge**: Tap **Install App** in the footer of **BORIX** (or use the browser's Install icon) to add **BORIX** to your home screen.
- **iOS Safari**: Tap **Install App** in the footer for step-by-step instructions (**Share → Add to Home Screen**). Requires HTTPS (for example via the included Caddy + Cloudflare profile).
- **Lock Screen Remote**: In the **Tuner** head unit transport bar, toggle **Lock Screen Remote** on. Because mobile browsers require an active audio session to display lock screen controls while audio actually plays out the Raspberry Pi, **BORIX** plays a lightweight silent audio loop on your phone so your lock screen displays live track title, artist, artwork, Play/Pause, and Next/Previous station controls.

### Playing Spotify Playlists via Spotify Soloist

1. Open the **Spotify** tab in the top navigation bar.
2. Click **Connect Spotify Account** to sign in via Spotify OAuth and browse your Spotify playlists directly inside **BORIX**.
3. Tap **Play** on any playlist (or paste a Spotify playlist URL/URI into the quick launcher). **BORIX** automatically pauses any active internet radio stream to free the 3.5mm aux jack and sends the playlist straight to **Spotify Soloist**.
4. You can also select **BORIX** from the Spotify app's **Devices** menu on any phone or laptop on the same LAN.

### Back-Office Management

1. **Radio Stations**: Add `http://` or `https://` MP3, AAC, or FLAC streams, reorder stations, favorite presets, or restore Radio Paradise defaults.
2. **Spotify Playlists**: Pin shared house Spotify playlist URLs/URIs so anyone on the home network can play them in one tap from the **Spotify** tab.
3. **Audio Hardware**: Scan Raspberry Pi ALSA cards, switch between the **3.5mm Headphone Jack** and **USB DAC**, and configure startup and max safety volume limits.
4. **Security & Devices**: Manage the Admin Account, 2FA TOTP + recovery codes, authorized devices, Admin PIN, and named **User PINs** that hide **Back-Office**.

---

## Local Development (Without a Raspberry Pi)

**BORIX** automatically detects whether Raspberry Pi ALSA hardware (`/dev/snd`, `mpv`, `aplay`) and a local **Spotify Soloist** daemon are available. When running on a laptop or in a browser preview environment, **BORIX** seamlessly falls back to browser radio playback and lets you test Admin 2FA device enrollment, PWA installation, and Spotify playlist management directly in the UI.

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
- **Caddy fails to issue a certificate**: Check `docker logs borix-caddy`, confirm `CLOUDFLARE_API_TOKEN` has `Zone:Read` and `DNS:Edit` for your zone, and verify `BORIX_DOMAIN` matches a DNS record in Cloudflare.
- **Locked out of Admin 2FA or Admin PIN**: Use one of your 8 single-use recovery codes to authorize a device, or if completely locked out, edit `./data/borix-config.json` on the Raspberry Pi (remove `adminPinHash` or set `requireDeviceAuth: false`) and restart with `docker compose restart borix`.
