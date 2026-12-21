import React, { useMemo, useState } from 'react';
import { Lock, ShieldCheck, Smartphone, X } from 'lucide-react';
import type { AdminAuthStatus, AudioSettings, PlaybackState, Station } from '../shared/types';
import { borixApi } from '../lib/api';
import { VfdSpectrum } from './VfdSpectrum';

const FALLBACK_ARTWORK = '/src/assets/images/analog_radio_artwork_1797887791771.jpg';

interface ReadOnlyNowPlayingProps {
  state: PlaybackState;
  stations: Station[];
  settings: AudioSettings;
  onDeviceAuthorized: (result: { auth: AdminAuthStatus; token: string | null; label: string }) => void;
}

export const ReadOnlyNowPlaying: React.FC<ReadOnlyNowPlayingProps> = ({
  state,
  stations,
  settings,
  onDeviceAuthorized,
}) => {
  const [artworkFailed, setArtworkFailed] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [signInAsAdmin, setSignInAsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeStation = useMemo(
    () => stations.find((s) => s.id === state.stationId) ?? null,
    [stations, state.stationId]
  );

  const isSpotify = state.source === 'spotify';
  const liveCoverUrl =
    state.track?.coverUrl && artworkFailed !== state.track.coverUrl
      ? state.track.coverUrl
      : FALLBACK_ARTWORK;

  const primaryTitle = isSpotify
    ? state.track?.title || 'Spotify Connect Session'
    : state.track?.title || activeStation?.name || 'BORIX Receiver Idle';

  const primarySubtitle = isSpotify
    ? [state.track?.artist, state.track?.album].filter(Boolean).join(' — ') ||
      `Playing on ${settings.spotifyDeviceName}`
    : state.track?.artist && state.track.artist !== activeStation?.name
      ? [state.track.artist, state.track.album, state.track.year].filter(Boolean).join(' · ')
      : activeStation?.genre || 'Nothing playing right now.';

  const trackSeed = `${state.source}:${state.stationId ?? ''}:${state.track?.title ?? ''}:${state.track?.artist ?? ''}`;

  const handleAuthorizeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await borixApi.authorizeDevice({
        username: username.trim(),
        password,
        code: totpCode.trim(),
        deviceLabel: deviceLabel.trim() || 'Authorized Device',
        signInAsAdmin,
      });
      setPassword('');
      setTotpCode('');
      setShowAuthModal(false);
      onDeviceAuthorized({
        auth: res.auth,
        token: res.token,
        label: res.device.label,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authorization failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Read-Only Alpine Head Unit */}
      <section
        aria-label="Read-Only Now Playing"
        className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 space-y-5"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-6 flex flex-col sm:flex-row gap-5 items-start">
            <div className="relative w-36 h-36 sm:w-44 sm:h-44 shrink-0 rounded-lg overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210]">
              <img
                src={liveCoverUrl}
                alt={primaryTitle}
                referrerPolicy="no-referrer"
                onError={() => {
                  if (state.track?.coverUrl && artworkFailed !== state.track.coverUrl) {
                    setArtworkFailed(state.track.coverUrl);
                  }
                }}
                className="w-full h-full object-cover"
              />
            </div>

            <div className="min-w-0 flex-1 flex flex-col justify-between h-full space-y-3">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B6257] dark:text-[#A89F92]">
                  <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                    {isSpotify
                      ? 'Spotify Connect'
                      : activeStation
                        ? activeStation.name
                        : 'BORIX Receiver'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Read-Only Now Playing</span>
                </div>

                <h1
                  style={{ textWrap: 'balance' }}
                  className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917] dark:text-[#F5F1EA] leading-tight"
                >
                  {primaryTitle}
                </h1>

                <p className="text-sm text-[#575047] dark:text-[#B5ACA0] leading-relaxed">
                  {primarySubtitle}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-[#6B6257] dark:text-[#A1978A] font-mono tabular-nums">
                <span>
                  {state.status === 'playing'
                    ? 'Playing'
                    : state.status === 'paused'
                      ? 'Paused'
                      : 'Stopped'}
                </span>
                <span aria-hidden="true">·</span>
                <span>Volume {state.muted ? 'Muted' : `${state.volume}%`}</span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6 flex flex-col">
            <VfdSpectrum
              status={state.status}
              source={state.source}
              volume={state.volume}
              muted={state.muted}
              trackSeed={trackSeed}
            />
          </div>
        </div>

        {/* Locked Controls Bar + Device Authorization CTA */}
        <div className="pt-5 border-t border-[#EAE4D8] dark:border-[#2A2520] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
            <div className="text-xs text-[#5E564C] dark:text-[#A99F91] leading-relaxed">
              <p className="font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                Playback controls are locked on this device
              </p>
              <p className="mt-0.5">
                An Admin can authorize this device once with 2FA to enable quick PIN-only login until revoked in Back-Office.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowAuthModal(true);
            }}
            className="h-11 px-5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] font-semibold text-xs flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Authorize This Device</span>
          </button>
        </div>
      </section>

      {/* Admin + 2FA Device Enrollment Modal */}
      {showAuthModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="authorize-device-heading"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
                  <Smartphone className="w-4 h-4" />
                </div>
                <div>
                  <h2
                    id="authorize-device-heading"
                    className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]"
                  >
                    Authorize Device with 2FA
                  </h2>
                  <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                    Sign in once as Admin to unlock PIN login on this browser
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAuthModal(false)}
                aria-label="Close authorization dialog"
                className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAuthorizeSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Device Name
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  placeholder="e.g. Living Room iPad or Boris iPhone"
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Admin Username *
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Admin Password *
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Authenticator 6-Digit Code (or Recovery Code) *
                </label>
                <input
                  type="text"
                  required
                  inputMode="text"
                  autoComplete="one-time-code"
                  maxLength={16}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.toUpperCase())}
                  placeholder="123456"
                  className="w-full h-11 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-base tracking-[0.25em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              <label className="flex items-center gap-2.5 text-xs text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer">
                <input
                  type="checkbox"
                  checked={signInAsAdmin}
                  onChange={(e) => setSignInAsAdmin(e.target.checked)}
                  className="w-4 h-4 accent-amber-600"
                />
                <span>Also open this session with Admin access</span>
              </label>

              {error && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAuthModal(false)}
                  className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {busy ? 'Authorizing...' : 'Approve Device'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
