import React, { useMemo, useState } from 'react';
import { KeyRound, Lock, ShieldCheck, Smartphone, Volume2, VolumeX, X } from 'lucide-react';
import type { AdminAuthStatus, AudioSettings, PlaybackState, Station } from '../shared/types';
import { borixApi } from '../lib/api';
import { VfdSpectrum } from './VfdSpectrum';
import { VfdProgressBar } from './VfdProgressBar';

const FALLBACK_ARTWORK = '/src/assets/images/analog_radio_artwork_1797887791771.jpg';
const VOLUME_SEGMENTS = 20;

interface ReadOnlyNowPlayingProps {
  mode: 'sign_in' | 'authorize_device';
  state: PlaybackState;
  stations: Station[];
  settings: AudioSettings;
  deviceLabel?: string | null;
  onSignedIn: (result: { token: string; auth: AdminAuthStatus }) => void;
  onDeviceAuthorized: (result: { auth: AdminAuthStatus; token: string | null; label: string }) => void;
}

export const ReadOnlyNowPlaying: React.FC<ReadOnlyNowPlayingProps> = ({
  mode,
  state,
  stations,
  settings,
  deviceLabel: trustedDeviceLabel,
  onSignedIn,
  onDeviceAuthorized,
}) => {
  const [artworkFailed, setArtworkFailed] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showPinModal, setShowPinModal] = useState(false);

  // PIN sign-in state
  const [pin, setPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  // Admin + 2FA device enrollment state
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

  const clampedVolume = Math.max(0, Math.min(100, Math.round(state.volume)));
  const activeSegments = state.muted ? 0 : Math.round((clampedVolume / 100) * VOLUME_SEGMENTS);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    const trimmed = pin.trim();
    if (!trimmed) {
      setPinError('Enter your PIN.');
      return;
    }
    setPinBusy(true);
    try {
      const res = await borixApi.loginPin(trimmed);
      setPin('');
      setShowPinModal(false);
      onSignedIn({ token: res.token, auth: res.auth });
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Incorrect PIN.');
    } finally {
      setPinBusy(false);
    }
  };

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
        aria-label="Live Now Playing"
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
                  <span>Live Now Playing</span>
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

              <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#6B6257] dark:text-[#A1978A] font-mono tabular-nums">
                <span>
                  {state.status === 'playing'
                    ? 'Playing'
                    : state.status === 'paused'
                      ? 'Paused'
                      : 'Stopped'}
                </span>
                {state.track?.bitrateLabel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{state.track.bitrateLabel}</span>
                  </>
                )}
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

        {/* Full-Width Retro VFD Playback Progress Bar (Spotify & Radio Paradise) */}
        <VfdProgressBar
          progress={state.trackProgress}
          status={state.status}
          source={state.source}
          serverUpdatedAt={state.updatedAt}
          isRadioParadise={Boolean(
            activeStation &&
              activeStation.rpChannel !== null &&
              activeStation.rpChannel !== undefined
          )}
        />

        {/* Read-Only Volume Level Meter */}
        <div
          role="meter"
          aria-label="Current master volume (read-only)"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={state.muted ? 0 : clampedVolume}
          aria-valuetext={state.muted ? 'Muted' : `${clampedVolume}%`}
          className="pt-4 border-t border-[#EAE4D8] dark:border-[#2A2520] flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[#5E564C] dark:text-[#A99F91] shrink-0">
            {state.muted ? (
              <VolumeX className="w-4 h-4 text-[#8E8477]" />
            ) : (
              <Volume2 className="w-4 h-4 text-amber-700 dark:text-amber-400" />
            )}
            <span>Master Volume</span>
            <span aria-hidden="true" className="text-[#B8AFA3] dark:text-[#575047]">
              ·
            </span>
            <span className="text-[#8E8477] dark:text-[#8E8477]">Read-only</span>
          </div>

          <div
            aria-hidden="true"
            className="flex-1 grid grid-cols-20 gap-1 items-center h-3"
          >
            {Array.from({ length: VOLUME_SEGMENTS }).map((_, index) => {
              const lit = index < activeSegments;
              const isHigh = index >= Math.floor(VOLUME_SEGMENTS * 0.8);
              const litClass = isHigh
                ? 'bg-red-600 dark:bg-red-500'
                : 'bg-amber-600 dark:bg-amber-400';
              return (
                <span
                  key={index}
                  className={`h-2.5 rounded-[2px] transition-colors ${
                    lit ? litClass : 'bg-[#EAE4D8] dark:bg-[#2A2520]'
                  }`}
                />
              );
            })}
          </div>

          <div className="font-mono tabular-nums text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] sm:w-16 sm:text-right shrink-0">
            {state.muted ? 'Muted' : `${clampedVolume}%`}
          </div>
        </div>

        {/* Locked Controls Bar + Sign In / Device Authorization CTA */}
        <div className="pt-5 border-t border-[#EAE4D8] dark:border-[#2A2520] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
            <div className="text-xs text-[#5E564C] dark:text-[#A99F91] leading-relaxed">
              {mode === 'authorize_device' ? (
                <>
                  <p className="font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                    Playback and volume controls are locked on this device
                  </p>
                  <p className="mt-0.5">
                    An Admin can authorize this device once with 2FA to enable quick PIN-only sign-in until revoked in Back-Office.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                    Sign in to control playback and volume
                  </p>
                  <p className="mt-0.5">
                    Enter your PIN to tune stations, adjust master volume, or play Spotify playlists
                    {trustedDeviceLabel ? ` · Trusted device: ${trustedDeviceLabel}` : '.'}
                  </p>
                </>
              )}
            </div>
          </div>

          {mode === 'authorize_device' ? (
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
          ) : (
            <button
              type="button"
              onClick={() => {
                setPinError(null);
                setPin('');
                setShowPinModal(true);
              }}
              className="h-11 px-5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] font-semibold text-xs flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <KeyRound className="w-4 h-4" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </section>

      {/* PIN Sign-In Modal */}
      {showPinModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="borix-readonly-pin-heading"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h2
                    id="borix-readonly-pin-heading"
                    className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]"
                  >
                    Sign In to{' '}
                    <span className="font-extrabold tracking-[0.1em] uppercase">BORIX</span>
                  </h2>
                  <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                    Enter your listener or Admin PIN
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                aria-label="Close sign-in dialog"
                className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePinSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="borix-readonly-pin-input"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1.5"
                >
                  PIN (4–8 digits)
                </label>
                <input
                  id="borix-readonly-pin-input"
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  maxLength={8}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="••••"
                  className="w-full h-12 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-xl tracking-[0.4em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              {pinError && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{pinError}</p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowPinModal(false)}
                  className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pinBusy}
                  className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {pinBusy ? 'Checking...' : 'Sign In'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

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
