import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, Moon, Sun, X } from 'lucide-react';
import type {
  AdminAuthStatus,
  AudioSettings,
  PlaybackState,
  SoloistStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  Station,
  StreamQuality,
} from './shared/types';
import { borixApi, subscribeBorixEvents } from './lib/api';
import { TunerView } from './components/TunerView';
import { SpotifyView } from './components/SpotifyView';
import { BackOfficeView } from './components/BackOfficeView';
import { ReadOnlyNowPlaying } from './components/ReadOnlyNowPlaying';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { useMediaSessionRemote } from './hooks/useMediaSessionRemote';

type ActiveTab = 'tuner' | 'spotify' | 'backoffice';

const INITIAL_SETTINGS: AudioSettings = {
  outputMode: 'headphone_jack',
  customAlsaDevice: '',
  spotifyDeviceName: 'BORIX',
  defaultVolume: 65,
  maxVolume: 95,
  preferredQuality: 'aac',
  autoTakeoverSpotify: true,
};

const INITIAL_STATE: PlaybackState = {
  source: 'idle',
  status: 'stopped',
  stationId: null,
  streamUrl: null,
  quality: 'aac',
  volume: 65,
  muted: false,
  driverMode: 'browser',
  activeAlsaDevice: 'default',
  track: null,
  spotify: {
    connected: false,
    deviceName: 'BORIX',
    event: 'idle',
  },
  lastError: null,
  updatedAt: new Date().toISOString(),
};

const INITIAL_AUTH: AdminAuthStatus = {
  needsSetup: true,
  envManaged: false,
  authenticated: false,
  role: null,
  userLabel: null,
  requirePinForListeners: false,
  hasUserPins: false,
  hasAdminAccount: false,
  adminUsername: null,
  totpEnabled: false,
  requireDeviceAuth: false,
  deviceTrusted: false,
  deviceLabel: null,
  deviceId: null,
  trustedDeviceCount: 0,
  recoveryCodesRemaining: 0,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('tuner');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = window.localStorage.getItem('borix_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'dark';
  });

  const [stations, setStations] = useState<Station[]>([]);
  const [spotifyPlaylists, setSpotifyPlaylists] = useState<SpotifyPlaylistPreset[]>([]);
  const [settings, setSettings] = useState<AudioSettings>(INITIAL_SETTINGS);
  const [playbackState, setPlaybackState] = useState<PlaybackState>(INITIAL_STATE);
  const [auth, setAuth] = useState<AdminAuthStatus>(INITIAL_AUTH);
  const [soloist, setSoloist] = useState<SoloistStatus>({
    enabled: true,
    connected: false,
    authenticated: false,
    wsUrl: 'ws://127.0.0.1:8080',
  });
  const [spotifyOAuth, setSpotifyOAuth] = useState<SpotifyOAuthStatus>({
    configured: false,
    connected: false,
  });
  // Strictly held in memory (never stored in localStorage/sessionStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [browserAudioNeedsGesture, setBrowserAudioNeedsGesture] = useState(false);

  // PIN gate / Switch PIN modal state
  const [showPinModal, setShowPinModal] = useState(false);
  const [gatePin, setGatePin] = useState('');
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateBusy, setGateBusy] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeStreamUrlRef = useRef<string | null>(null);
  const volumeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  // Bump counter to re-bootstrap after device authorization or revocation
  const [bootstrapRev, setBootstrapRev] = useState(0);

  // Determine whether this browser is an unrecognized device restricted to Read-Only Now Playing
  const isReadOnlyDevice =
    !loading && auth.requireDeviceAuth && !auth.deviceTrusted && auth.role !== 'admin';

  // Determine whether Back-Office is visible in navigation & shortcuts:
  // Hidden for any User PIN session, and hidden for unauthenticated visitors once User PINs exist.
  const canAccessBackOffice =
    !isReadOnlyDevice &&
    (auth.role === 'admin' ||
      auth.needsSetup ||
      (!auth.hasUserPins && !auth.requirePinForListeners && auth.role !== 'user'));

  const isLockedBehindPinGate =
    !loading &&
    !isReadOnlyDevice &&
    auth.requirePinForListeners &&
    !auth.authenticated &&
    !auth.needsSetup;

  // Ensure activeTab automatically returns to Tuner whenever Back-Office is hidden
  useEffect(() => {
    if (!canAccessBackOffice && activeTab === 'backoffice') {
      setActiveTab('tuner');
    }
  }, [canAccessBackOffice, activeTab]);

  // Sync Tailwind v4 `.dark` class on <html> and dynamic PWA theme-color meta tag
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#141210' : '#F6F4EF');
    }
    try {
      window.localStorage.setItem('borix_theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  // Bootstrap + header-authenticated SSE subscription (re-runs when sessionToken or bootstrapRev changes)
  useEffect(() => {
    let mounted = true;
    let unsubscribeEvents: (() => void) | null = null;

    borixApi
      .bootstrap(sessionToken)
      .then((data) => {
        if (!mounted) return;
        setPlaybackState(data.state);
        setStations(data.stations);
        setSpotifyPlaylists(data.spotifyPlaylists || []);
        setSettings(data.settings);
        setAuth(data.auth);
        if (data.soloist) setSoloist(data.soloist);
        if (data.spotifyOAuth) setSpotifyOAuth(data.spotifyOAuth);

        const isDeviceReadOnly =
          data.auth.requireDeviceAuth && !data.auth.deviceTrusted && data.auth.role !== 'admin';
        const canSubscribe =
          isDeviceReadOnly || !data.auth.requirePinForListeners || data.auth.authenticated;

        if (canSubscribe) {
          unsubscribeEvents = subscribeBorixEvents(sessionToken, {
            onState: (nextState) => {
              if (mounted) setPlaybackState(nextState);
            },
            onStations: (nextStations) => {
              if (mounted) setStations(nextStations);
            },
            onSpotifyPlaylists: (nextPlaylists) => {
              if (mounted) setSpotifyPlaylists(nextPlaylists);
            },
            onSettings: (nextSettings) => {
              if (mounted) setSettings(nextSettings);
            },
            onSoloist: (nextSoloist) => {
              if (mounted) setSoloist(nextSoloist);
            },
            onDeviceRevoked: (payload) => {
              if (!mounted) return;
              if (data.auth.deviceId && payload.deviceId === data.auth.deviceId) {
                setSessionToken(null);
                setBootstrapRev((n) => n + 1);
                notify('This device authorization was revoked in Back-Office.');
              }
            },
          });
        }
      })
      .catch(() => {
        // Keep defaults if offline
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
      unsubscribeEvents?.();
    };
  }, [sessionToken, bootstrapRev, notify]);

  // Browser HTML5 audio fallback (only active when driverMode === 'browser', i.e., non-Pi preview)
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) return;

    const effectiveVolume = playbackState.muted
      ? 0
      : Math.max(0, Math.min(1, playbackState.volume / 100));
    audioEl.volume = effectiveVolume;

    if (playbackState.driverMode !== 'browser' || isLockedBehindPinGate || isReadOnlyDevice) {
      if (!audioEl.paused) {
        audioEl.pause();
        audioEl.removeAttribute('src');
        activeStreamUrlRef.current = null;
      }
      return;
    }

    const shouldPlayRadio =
      playbackState.source === 'radio' &&
      playbackState.status === 'playing' &&
      Boolean(playbackState.streamUrl);

    if (shouldPlayRadio && playbackState.streamUrl) {
      if (activeStreamUrlRef.current !== playbackState.streamUrl) {
        activeStreamUrlRef.current = playbackState.streamUrl;
        audioEl.src = playbackState.streamUrl;
        audioEl.load();
      }
      const playPromise = audioEl.play();
      if (playPromise) {
        playPromise
          .then(() => setBrowserAudioNeedsGesture(false))
          .catch(() => setBrowserAudioNeedsGesture(true));
      }
    } else {
      if (!audioEl.paused) {
        audioEl.pause();
      }
      if (playbackState.status === 'stopped' || playbackState.source !== 'radio') {
        activeStreamUrlRef.current = null;
        audioEl.removeAttribute('src');
      }
      setBrowserAudioNeedsGesture(false);
    }
  }, [
    isLockedBehindPinGate,
    isReadOnlyDevice,
    playbackState.driverMode,
    playbackState.source,
    playbackState.status,
    playbackState.streamUrl,
    playbackState.volume,
    playbackState.muted,
  ]);

  const handleUnlockBrowserAudio = () => {
    const audioEl = audioRef.current;
    if (!audioEl || !playbackState.streamUrl) return;
    audioEl.src = playbackState.streamUrl;
    audioEl
      .play()
      .then(() => setBrowserAudioNeedsGesture(false))
      .catch(() => setBrowserAudioNeedsGesture(true));
  };

  // Unified PIN Sign-In (works for both Listener User PINs and Admin PIN)
  const handlePinSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setGateError(null);
    if (!gatePin.trim()) {
      setGateError('Enter your PIN.');
      return;
    }
    setGateBusy(true);
    try {
      const res = await borixApi.loginPin(gatePin.trim());
      setGatePin('');
      setShowPinModal(false);
      setSessionToken(res.token);
      setAuth(res.auth);
      if (res.auth.role === 'user') {
        setActiveTab('tuner');
        notify(`Signed in as ${res.auth.userLabel || 'Listener'}.`);
      } else {
        notify('Signed in with Admin access.');
      }
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Incorrect PIN.');
    } finally {
      setGateBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (sessionToken) {
      try {
        const res = await borixApi.logout(sessionToken);
        setAuth(res.auth);
      } catch {
        setAuth((prev) => ({ ...prev, authenticated: false, role: null, userLabel: null }));
      }
    }
    setSessionToken(null);
    setActiveTab('tuner');
    notify('Signed out.');
  };

  // Playback action handlers
  const handleSelectStation = async (stationId: string) => {
    try {
      const res = await borixApi.playStation(stationId, undefined, sessionToken);
      setPlaybackState(res.state);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to tune station.');
    }
  };

  const handleControl = async (action: 'pause' | 'resume' | 'stop' | 'next' | 'prev') => {
    try {
      const res = await borixApi.controlPlayback(action, sessionToken);
      setPlaybackState(res.state);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Playback command failed.');
    }
  };

  const handleVolumeChange = (nextVolume: number) => {
    setPlaybackState((prev) => ({
      ...prev,
      volume: nextVolume,
      muted: nextVolume === 0 ? prev.muted : false,
    }));

    if (volumeDebounceRef.current) {
      clearTimeout(volumeDebounceRef.current);
    }
    volumeDebounceRef.current = setTimeout(() => {
      void borixApi
        .setVolume({ volume: nextVolume }, sessionToken)
        .then((res) => setPlaybackState(res.state))
        .catch(() => {});
    }, 65);
  };

  const handleToggleMute = async () => {
    const nextMuted = !playbackState.muted;
    setPlaybackState((prev) => ({ ...prev, muted: nextMuted }));
    try {
      const res = await borixApi.setVolume({ muted: nextMuted }, sessionToken);
      setPlaybackState(res.state);
    } catch {
      // Ignore
    }
  };

  const handleQualityChange = async (quality: StreamQuality) => {
    try {
      const res = await borixApi.setQuality(quality, sessionToken);
      setPlaybackState(res.state);
      notify(`Switched stream quality to ${quality === 'flac' ? 'FLAC Lossless' : 'AAC 320 kbps'}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not change quality.');
    }
  };

  const handleSimulateSpotify = async (action: 'connect' | 'pause' | 'disconnect') => {
    try {
      const res = await borixApi.triggerSpotifyPreview(action, sessionToken);
      setPlaybackState(res.state);
      if (action === 'connect') {
        notify('Spotify Connect took over audio output and paused internet radio.');
      } else if (action === 'disconnect') {
        notify('Spotify Connect session disconnected.');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Action unavailable.');
    }
  };

  const handleReturnToRadio = () => {
    setActiveTab('tuner');
    if (stations.length > 0) {
      void handleSelectStation(playbackState.stationId || stations[0].id);
    }
  };

  // Media Session API + Optional Lock Screen Remote silent bridge
  const { lockScreenEnabled, lockScreenSupported, toggleLockScreenRemote } = useMediaSessionRemote({
    state: playbackState,
    stations,
    settings,
    canControl: !isReadOnlyDevice && !isLockedBehindPinGate,
    onControl: (action) => void handleControl(action),
    onSelectStation: (stationId) => void handleSelectStation(stationId),
  });

  const handleToggleLockScreen = async () => {
    const active = await toggleLockScreenRemote();
    notify(
      active
        ? 'Lock Screen Remote enabled — BORIX controls will appear on your lock screen.'
        : 'Lock Screen Remote turned off.'
    );
  };

  const navItems = canAccessBackOffice
    ? ([
        { id: 'tuner' as ActiveTab, label: 'Tuner' },
        { id: 'spotify' as ActiveTab, label: 'Spotify Connect' },
        { id: 'backoffice' as ActiveTab, label: 'Back-Office' },
      ] as const)
    : ([
        { id: 'tuner' as ActiveTab, label: 'Tuner' },
        { id: 'spotify' as ActiveTab, label: 'Spotify Connect' },
      ] as const);

  // Read-Only Now Playing mode for unrecognized devices when 2FA device auth is enforced
  if (isReadOnlyDevice) {
    return (
      <div className="min-h-screen flex flex-col bg-[#F6F4EF] text-[#1C1917] dark:bg-[#141210] dark:text-[#F5F1EA] transition-colors duration-200">
        <audio ref={audioRef} preload="none" className="hidden" />

        <header className="sticky top-0 z-30 border-b border-[#E3DDD2] dark:border-[#2A2520] bg-[#F6F4EF]/95 dark:bg-[#141210]/95 backdrop-blur-sm">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
            <span className="font-display text-xl sm:text-2xl font-extrabold tracking-[0.16em] uppercase text-[#1C1917] dark:text-[#F5F1EA] whitespace-nowrap shrink-0">
              BORIX
            </span>
            <div aria-hidden="true" />
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Light Mode</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-amber-700" />
                  <span className="hidden sm:inline">Dark Mode</span>
                </>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
          <ReadOnlyNowPlaying
            state={playbackState}
            stations={stations}
            settings={settings}
            onDeviceAuthorized={({ auth: nextAuth, token, label }) => {
              if (token) setSessionToken(token);
              setAuth(nextAuth);
              setBootstrapRev((n) => n + 1);
              notify(`Authorized "${label}" for PIN login.`);
            }}
          />
        </main>

        <footer className="border-t border-[#E3DDD2] dark:border-[#24201C] py-5 mt-8">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-3 text-xs text-[#6B6257] dark:text-[#8E8477]">
            <div className="flex items-center gap-2">
              <span className="font-display font-extrabold tracking-[0.14em] uppercase text-[#1C1917] dark:text-[#F5F1EA]">
                BORIX
              </span>
              <span aria-hidden="true">·</span>
              <span>Read-Only Now Playing</span>
            </div>
            <PWAInstallButton />
          </div>
        </footer>

        <OfflineIndicator />

        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-5 right-5 z-40 max-w-sm rounded-lg border border-[#D4CBB9] dark:border-[#3A332B] bg-white dark:bg-[#231F1B] px-4 py-3 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] shadow-lg"
          >
            {toast}
          </div>
        )}
      </div>
    );
  }

  // Full-screen PIN Lock Gate when Require PIN is enabled & visitor is unauthenticated
  if (isLockedBehindPinGate) {
    return (
      <div className="min-h-screen flex flex-col bg-[#F6F4EF] text-[#1C1917] dark:bg-[#141210] dark:text-[#F5F1EA] transition-colors duration-200">
        <audio ref={audioRef} preload="none" className="hidden" />

        <header className="border-b border-[#E3DDD2] dark:border-[#2A2520] bg-[#F6F4EF]/95 dark:bg-[#141210]/95">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
            <span className="font-display text-xl sm:text-2xl font-extrabold tracking-[0.16em] uppercase text-[#1C1917] dark:text-[#F5F1EA] whitespace-nowrap shrink-0">
              BORIX
            </span>
            <div aria-hidden="true" />
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Light Mode</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-amber-700" />
                  <span className="hidden sm:inline">Dark Mode</span>
                </>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <section className="w-full max-w-md rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 sm:p-8 space-y-6">
            <div className="space-y-2">
              <div className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-amber-700 dark:text-amber-400">
                <Lock className="w-5 h-5" />
              </div>
              <h1 className="font-display text-2xl font-bold text-[#1C1917] dark:text-[#F5F1EA] pt-2">
                Enter PIN for{' '}
                <span className="font-extrabold tracking-[0.12em] uppercase">BORIX</span>
              </h1>
              <p className="text-sm text-[#5E564C] dark:text-[#A99F91] leading-relaxed">
                Enter your personal PIN to listen to radio stations and control playback.
              </p>
            </div>

            <form onSubmit={handlePinSignIn} className="space-y-4">
              <div>
                <label
                  htmlFor="borix-gate-pin"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1.5"
                >
                  PIN
                </label>
                <input
                  id="borix-gate-pin"
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  maxLength={8}
                  value={gatePin}
                  onChange={(e) => setGatePin(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="••••"
                  className="w-full h-12 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xl tracking-[0.4em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              {gateError && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{gateError}</p>
              )}

              <button
                type="submit"
                disabled={gateBusy}
                className="w-full h-11 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] font-semibold text-sm transition-colors disabled:opacity-50 cursor-pointer"
              >
                {gateBusy ? 'Checking PIN...' : 'Unlock BORIX'}
              </button>
            </form>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F4EF] text-[#1C1917] dark:bg-[#141210] dark:text-[#F5F1EA] transition-colors duration-200">
      {/* Hidden browser audio element used only in non-Pi preview mode */}
      <audio ref={audioRef} preload="none" className="hidden" />

      {/* Strict 1-Row, 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[#E3DDD2] dark:border-[#2A2520] bg-[#F6F4EF]/95 dark:bg-[#141210]/95 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Bold Uppercase BORIX Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('tuner')}
            className="font-display text-xl sm:text-2xl font-extrabold tracking-[0.16em] uppercase text-[#1C1917] dark:text-[#F5F1EA] whitespace-nowrap shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
          >
            BORIX
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links (Back-Office hidden for User PINs) */}
          <nav aria-label="Primary navigation" className="flex items-center gap-6 sm:gap-8">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'text-[#1C1917] dark:text-[#F5F1EA]'
                      : 'text-[#6B6257] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-0.5 bg-amber-600 dark:bg-amber-400"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Utility Action (Theme Toggle) */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Light Mode</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-amber-700" />
                  <span className="hidden sm:inline">Dark Mode</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {loading ? (
          <div className="space-y-6 animate-pulse">
            <div className="h-44 rounded-xl bg-[#EAE4D8] dark:bg-[#1E1B18]" />
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 h-72 rounded-xl bg-[#EAE4D8] dark:bg-[#1E1B18]" />
              <div className="lg:col-span-5 h-72 rounded-xl bg-[#EAE4D8] dark:bg-[#1E1B18]" />
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'tuner' && (
              <TunerView
                stations={stations}
                state={playbackState}
                settings={settings}
                browserAudioNeedsGesture={browserAudioNeedsGesture}
                onUnlockBrowserAudio={handleUnlockBrowserAudio}
                onSelectStation={handleSelectStation}
                onControl={handleControl}
                onVolumeChange={handleVolumeChange}
                onToggleMute={handleToggleMute}
                onQualityChange={handleQualityChange}
                canAccessBackOffice={canAccessBackOffice}
                onOpenBackOffice={() => setActiveTab('backoffice')}
                lockScreenEnabled={lockScreenEnabled}
                lockScreenSupported={lockScreenSupported}
                onToggleLockScreen={() => void handleToggleLockScreen()}
              />
            )}

            {activeTab === 'spotify' && (
              <SpotifyView
                state={playbackState}
                settings={settings}
                soloist={soloist}
                spotifyOAuth={spotifyOAuth}
                spotifyPlaylists={spotifyPlaylists}
                sessionToken={sessionToken}
                onSpotifyOAuthChanged={setSpotifyOAuth}
                onPlaybackUpdated={setPlaybackState}
                onSimulateSpotify={handleSimulateSpotify}
                onReturnToRadio={handleReturnToRadio}
                onNotify={notify}
              />
            )}

            {activeTab === 'backoffice' && canAccessBackOffice && (
              <BackOfficeView
                auth={auth}
                adminToken={sessionToken}
                stations={stations}
                spotifyPlaylists={spotifyPlaylists}
                settings={settings}
                onAuthenticated={(token, nextAuth) => {
                  setSessionToken(token);
                  setAuth(nextAuth);
                }}
                onAuthPolicyChanged={(patch) => {
                  setAuth((prev) => ({ ...prev, ...patch }));
                }}
                onLoggedOut={(nextAuth) => {
                  setSessionToken(null);
                  setAuth(nextAuth);
                  setActiveTab('tuner');
                }}
                onStationsUpdated={setStations}
                onSpotifyPlaylistsUpdated={setSpotifyPlaylists}
                onSettingsUpdated={setSettings}
                onTestPlayStation={(stationId) => {
                  setActiveTab('tuner');
                  void handleSelectStation(stationId);
                }}
                onNotify={notify}
              />
            )}
          </>
        )}
      </main>

      {/* Quiet Footer with discreet PIN session switch */}
      <footer className="border-t border-[#E3DDD2] dark:border-[#24201C] py-5 mt-8">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-3 text-xs text-[#6B6257] dark:text-[#8E8477]">
          <div className="flex items-center gap-2">
            <span className="font-display font-extrabold tracking-[0.14em] uppercase text-[#1C1917] dark:text-[#F5F1EA]">
              BORIX
            </span>
            <span aria-hidden="true">·</span>
            <span>Raspberry Pi Network Radio &amp; Spotify Connect Receiver</span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <PWAInstallButton />
            {auth.deviceTrusted && auth.deviceLabel && (
              <>
                <span className="text-[#5E564C] dark:text-[#A99F91]">
                  Trusted: {auth.deviceLabel}
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            {auth.authenticated ? (
              <>
                <span>Signed in as {auth.userLabel || (auth.role === 'admin' ? 'Admin' : 'Listener')}</span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => {
                    setGatePin('');
                    setGateError(null);
                    setShowPinModal(true);
                  }}
                  className="text-[#1C1917] dark:text-[#D9D1C5] hover:text-amber-700 dark:hover:text-amber-400 font-medium cursor-pointer"
                >
                  Switch PIN
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                >
                  Lock
                </button>
              </>
            ) : !auth.needsSetup ? (
              <button
                type="button"
                onClick={() => {
                  setGatePin('');
                  setGateError(null);
                  setShowPinModal(true);
                }}
                className="inline-flex items-center gap-1.5 text-[#5E564C] dark:text-[#A99F91] hover:text-amber-700 dark:hover:text-amber-400 font-medium cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>PIN Sign-In</span>
              </button>
            ) : (
              <span>Default streams curated with Radio Paradise</span>
            )}
          </div>
        </div>
      </footer>

      <OfflineIndicator />

      {/* Switch PIN Modal (used to change between User PINs and Admin PIN cleanly) */}
      {showPinModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="switch-pin-heading"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="switch-pin-heading"
                className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]"
              >
                Enter PIN
              </h2>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                aria-label="Close PIN dialog"
                className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePinSignIn} className="space-y-4">
              <div>
                <label
                  htmlFor="borix-switch-pin"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1.5"
                >
                  User or Admin PIN
                </label>
                <input
                  id="borix-switch-pin"
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  maxLength={8}
                  value={gatePin}
                  onChange={(e) => setGatePin(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="••••"
                  className="w-full h-11 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-lg tracking-[0.35em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              {gateError && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{gateError}</p>
              )}

              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowPinModal(false)}
                  className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={gateBusy}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {gateBusy ? 'Verifying...' : 'Sign In'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Subtle Toast Confirmation */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-40 max-w-sm rounded-lg border border-[#D4CBB9] dark:border-[#3A332B] bg-white dark:bg-[#231F1B] px-4 py-3 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
