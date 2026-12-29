import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, KeyRound, Moon, ShieldCheck, Smartphone, Sun, X } from 'lucide-react';
import { NO_PERMISSIONS } from './shared/types';
import type {
  AdminAuthStatus,
  AudioSettings,
  PlaybackState,
  ScheduleRule,
  ScheduleStatus,
  SoloistStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  SpotifyReshuffleQuota,
  Station,
  StreamQuality,
} from './shared/types';
import { borixApi, subscribeBorixEvents, type BorixApiError } from './lib/api';
import { TunerView } from './components/TunerView';
import { SpotifyView } from './components/SpotifyView';
import { BackOfficeView } from './components/BackOfficeView';
import { ReadOnlyNowPlaying } from './components/ReadOnlyNowPlaying';
import { AdminAuthModal } from './components/AdminAuthModal';
import { ListenerSchedulesModal } from './components/ListenerSchedulesModal';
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
  spotifyCrossfadeSeconds: 0,
  spotifyReshuffleLimit: 5,
  spotifyReshuffleWindowMinutes: 30,
  liveSpectrumEnabled: false,
};

const INITIAL_RESHUFFLE_QUOTA: SpotifyReshuffleQuota = {
  limit: 5,
  windowMinutes: 30,
  used: 0,
  remaining: 5,
  windowStartedAt: null,
  resetsAt: null,
  serverNow: Date.now(),
};

const INITIAL_SCHEDULE_STATUS: ScheduleStatus = {
  powerOffLocked: false,
  lockedRuleName: null,
  fadeOutActive: false,
  fadeOutSecondsLeft: 0,
  activeTimezone: 'UTC',
  serverTimezone: 'UTC',
  defaultOnSource: { type: 'none' },
  nextEvent: null,
  nextTurnOn: null,
  lastError: null,
  lastExecutedLabel: null,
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
  trackProgress: null,
  spotify: {
    connected: false,
    deviceName: 'BORIX',
    event: 'idle',
    shuffle: false,
  },
  queue: [],
  history: [],
  queueSourceNote: null,
  channelArt: {},
  lastError: null,
  updatedAt: new Date().toISOString(),
};

const INITIAL_AUTH: AdminAuthStatus = {
  needsSetup: true,
  requiresAdminSetup: true,
  requiresTotpSetup: true,
  requiresLegacyPinClaim: false,
  pending2faSetup: false,
  envManaged: false,
  authenticated: false,
  role: null,
  userId: null,
  userLabel: null,
  userRole: null,
  permissions: { ...NO_PERMISSIONS },
  requirePinForListeners: true,
  hasUserPins: false,
  hasAdminAccount: false,
  adminUsername: null,
  totpEnabled: false,
  requireDeviceAuth: true,
  deviceTrusted: false,
  deviceLabel: null,
  deviceId: null,
  trustedDeviceCount: 0,
  recoveryCodesRemaining: 0,
  pinSessionPolicy: { mode: 'duration', durationMinutes: 720 },
  sessionExpiresAt: null,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('tuner');
  const [backOfficeTab, setBackOfficeTab] = useState<
    'stations' | 'spotify' | 'schedules' | 'hardware' | 'security'
  >('stations');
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
  const [reshuffleQuota, setReshuffleQuota] =
    useState<SpotifyReshuffleQuota>(INITIAL_RESHUFFLE_QUOTA);
  const [schedules, setSchedules] = useState<ScheduleRule[]>([]);
  const [scheduleStatus, setScheduleStatus] = useState<ScheduleStatus>(INITIAL_SCHEDULE_STATUS);
  // Strictly held in memory (never stored in localStorage/sessionStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [browserAudioNeedsGesture, setBrowserAudioNeedsGesture] = useState(false);

  // PIN gate / Switch PIN modal state
  const [showPinModal, setShowPinModal] = useState(false);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [showListenerSchedules, setShowListenerSchedules] = useState(false);
  const [pendingAdminToken, setPendingAdminToken] = useState<string | null>(null);
  const [gatePin, setGatePin] = useState('');
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateBusy, setGateBusy] = useState(false);
  const [quickTrustLabel, setQuickTrustLabel] = useState('');
  const [quickTrustBusy, setQuickTrustBusy] = useState(false);
  const [quickTrustDismissed, setQuickTrustDismissed] = useState(false);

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

  // Strict policy: only Admin sessions (with 2FA) or Listener PIN sessions on authorized devices may control BORIX
  const isReadOnlyViewer =
    !loading && auth.role !== 'admin' && (auth.role !== 'user' || !auth.deviceTrusted);

  // Back-Office is strictly limited to signed-in Admins (Username + Password + 2FA)
  const canAccessBackOffice = !isReadOnlyViewer && auth.role === 'admin';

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
        if (data.reshuffleQuota) setReshuffleQuota(data.reshuffleQuota);
        if (Array.isArray(data.schedules)) setSchedules(data.schedules);
        if (data.scheduleStatus) setScheduleStatus(data.scheduleStatus);

        // Always subscribe to live SSE (backend automatically sanitizes events for signed-out viewers)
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
          onSpotifyOAuth: (nextOAuth) => {
            if (mounted) setSpotifyOAuth(nextOAuth);
          },
          onReshuffleQuota: (nextQuota) => {
            if (mounted) setReshuffleQuota(nextQuota);
          },
          onSchedules: (nextSchedules) => {
            if (mounted) setSchedules(nextSchedules);
          },
          onScheduleStatus: (nextStatus) => {
            if (mounted) setScheduleStatus(nextStatus);
          },
          onDeviceRevoked: (payload) => {
            if (!mounted) return;
            if (data.auth.deviceId && payload.deviceId === data.auth.deviceId) {
              setSessionToken(null);
              setBootstrapRev((n) => n + 1);
              notify('This device authorization was revoked in Back-Office.');
            }
          },
          onUserRevoked: (payload) => {
            if (!mounted) return;
            if (data.auth.userId && payload.userId === data.auth.userId) {
              setSessionToken(null);
              setShowListenerSchedules(false);
              setBootstrapRev((n) => n + 1);
              notify(
                payload.reason === 'pin_changed'
                  ? 'Your PIN code was changed. Please sign in again with the new PIN.'
                  : 'Your User PIN was revoked by an administrator.'
              );
            }
          },
          onAuthUpdated: (payload) => {
            if (!mounted) return;
            if (data.auth.userId && payload.userId === data.auth.userId) {
              setBootstrapRev((n) => n + 1);
              notify('Your permissions were updated by an administrator.');
            }
          },
        });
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

    if (playbackState.driverMode !== 'browser' || isReadOnlyViewer) {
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
    isReadOnlyViewer,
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
    try {
      const res = await borixApi.logout(sessionToken);
      setAuth(res.auth);
    } catch {
      setAuth((prev) => ({
        ...prev,
        authenticated: false,
        pending2faSetup: false,
        role: null,
        userLabel: null,
        sessionExpiresAt: null,
      }));
    }
    setSessionToken(null);
    setPendingAdminToken(null);
    setQuickTrustDismissed(false);
    setActiveTab('tuner');
    setBootstrapRev((n) => n + 1);
    notify('Session locked.');
  };

  const handleQuickAuthorizeCurrentDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken) return;
    setQuickTrustBusy(true);
    try {
      const res = await borixApi.trustCurrentDevice(
        quickTrustLabel.trim() || 'Authorized Device',
        sessionToken
      );
      setQuickTrustLabel('');
      setAuth((prev) => ({
        ...prev,
        deviceTrusted: true,
        deviceId: res.device.id,
        deviceLabel: res.device.label,
        trustedDeviceCount: res.devices.length,
      }));
      notify(`Authorized "${res.device.label}" for listener PIN login.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not authorize this device.');
    } finally {
      setQuickTrustBusy(false);
    }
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

  const handlePlayFavoriteSpotifyPlaylist = async (
    playlist: SpotifyPlaylistPreset,
    options?: { shuffle?: boolean }
  ) => {
    try {
      const res = await borixApi.playSpotifyPlaylist(
        {
          uri: playlist.uri,
          name: playlist.name,
          coverUrl: playlist.coverUrl,
          shuffle: options?.shuffle ?? true,
        },
        sessionToken
      );
      setPlaybackState(res.state);
      const targetName = res.deviceName || settings.spotifyDeviceName || 'BORIX';
      notify(
        `Playing "${playlist.name}"${options?.shuffle !== false ? ' (Shuffle On)' : ''} on ${targetName}.`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not start Spotify playlist.');
    }
  };

  const handleToggleShuffle = async (enabled: boolean) => {
    setPlaybackState((prev) => ({
      ...prev,
      spotify: { ...prev.spotify, shuffle: enabled },
    }));
    try {
      const res = await borixApi.setSpotifyShuffle(enabled, sessionToken);
      setPlaybackState(res.state);
      notify(enabled ? 'Spotify Shuffle turned on.' : 'Spotify Shuffle turned off.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update shuffle state.');
    }
  };

  const handleReshuffleSpotifyQueue = async () => {
    try {
      const res = await borixApi.reshuffleSpotifyQueue(sessionToken);
      setPlaybackState(res.state);
      setReshuffleQuota(res.reshuffleQuota);
      if (res.unlimited) {
        notify('Queue reshuffled (Admin unlimited).');
      } else if (res.reshuffleQuota.remaining === 0) {
        notify(
          `Queue reshuffled. No listener reshuffles left until auto-renewal.`
        );
      } else {
        notify(
          `Queue reshuffled. ${res.reshuffleQuota.remaining} of ${res.reshuffleQuota.limit} left in this window.`
        );
      }
    } catch (err) {
      const apiErr = err as BorixApiError;
      if (apiErr.reshuffleQuota) {
        setReshuffleQuota(apiErr.reshuffleQuota);
      }
      if (apiErr.scheduleStatus) {
        setScheduleStatus(apiErr.scheduleStatus);
      }
      notify(apiErr instanceof Error ? apiErr.message : 'Could not reshuffle Spotify queue.');
    }
  };

  const handleAdminTurnOnOverride = async (playDefaultSource = false) => {
    if (!sessionToken) return;
    try {
      const res = await borixApi.setSchedulePower('turn_on', sessionToken, { playDefaultSource });
      setScheduleStatus(res.status);
      setPlaybackState(res.state);
      notify(
        playDefaultSource
          ? 'BORIX turned on and started the default source.'
          : 'BORIX unlocked — listeners can now make changes.'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not turn BORIX on.');
    }
  };

  const handleAdminFadeOff = async () => {
    if (!sessionToken) return;
    try {
      const res = await borixApi.setSchedulePower('turn_off', sessionToken);
      setScheduleStatus(res.status);
      setPlaybackState(res.state);
      notify('Starting 10-second fade-out shutoff.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not start fade-out shutoff.');
    }
  };

  const handleRefreshSpotifyQueue = useCallback(async () => {
    try {
      const res = await borixApi.getSpotifyQueue(sessionToken);
      if (res.state) {
        setPlaybackState(res.state);
      }
      if (res.syncing) {
        setTimeout(() => {
          void borixApi
            .getSpotifyQueue(sessionToken)
            .then((retryRes) => {
              if (retryRes.state) setPlaybackState(retryRes.state);
            })
            .catch(() => {});
        }, 1400);
      }
    } catch {
      // Ignore transient queue fetch errors
    }
  }, [sessionToken]);

  // Media Session API + Optional Lock Screen Remote silent bridge (disabled for signed-out viewers)
  const { lockScreenEnabled, lockScreenSupported, toggleLockScreenRemote } = useMediaSessionRemote({
    state: playbackState,
    stations,
    settings,
    canControl: !isReadOnlyViewer && (auth.role === 'admin' || auth.permissions.playback),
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

  // Live Read-Only Now Playing mode for all signed-out viewers (both unrecognized devices and PIN-pending browsers)
  if (isReadOnlyViewer) {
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
            auth={auth}
            state={playbackState}
            stations={stations}
            settings={settings}
            deviceLabel={auth.deviceTrusted ? auth.deviceLabel : null}
            pendingAdminToken={pendingAdminToken}
            onPendingAdminToken={(token, nextAuth) => {
              setPendingAdminToken(token);
              setAuth(nextAuth);
            }}
            onSignedIn={({ token, auth: nextAuth, authorizedDeviceLabel }) => {
              setPendingAdminToken(null);
              setSessionToken(token);
              setAuth(nextAuth);
              setQuickTrustDismissed(false);
              setBootstrapRev((n) => n + 1);
              if (nextAuth.role === 'user') {
                setActiveTab('tuner');
                notify(`Signed in as ${nextAuth.userLabel || 'Listener'}.`);
              } else if (authorizedDeviceLabel) {
                notify(`Admin signed in and authorized "${authorizedDeviceLabel}".`);
              } else {
                notify('Signed in with Admin access.');
              }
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
              <span>Live Now Playing (Read-Only)</span>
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
                  onClick={() => {
                    if (item.id === 'backoffice') setBackOfficeTab('stations');
                    setActiveTab(item.id);
                  }}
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

          {/* Zone 3: Primary Utility Actions (Listener Schedules + Theme Toggle) */}
          <div className="shrink-0 flex items-center gap-2">
            {auth.role === 'user' && auth.permissions.schedules && (
              <button
                type="button"
                onClick={() => setShowListenerSchedules(true)}
                className="h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                <CalendarClock className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span className="hidden sm:inline">Schedules</span>
              </button>
            )}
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
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {!loading && auth.authenticated && auth.role === 'admin' && !auth.deviceTrusted && !quickTrustDismissed && (
          <form
            onSubmit={handleQuickAuthorizeCurrentDevice}
            className="rounded-xl border border-amber-600/35 dark:border-amber-400/30 bg-amber-50/75 dark:bg-amber-950/20 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center gap-3"
          >
            <div className="flex items-start gap-2.5 flex-1 min-w-0">
              <Smartphone className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-[#5E564C] dark:text-[#B5ACA0]">
                <span className="font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                  This browser is not authorized yet.
                </span>{' '}
                Authorize it now so listeners can sign in with a PIN here, or dismiss for a temporary Admin session.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <input
                type="text"
                maxLength={60}
                value={quickTrustLabel}
                onChange={(e) => setQuickTrustLabel(e.target.value)}
                placeholder="Device name"
                className="h-9 w-40 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-xs text-[#1C1917] dark:text-[#F5F1EA]"
              />
              <button
                type="submit"
                disabled={quickTrustBusy}
                className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                {quickTrustBusy ? 'Saving...' : 'Authorize Device'}
              </button>
              <button
                type="button"
                onClick={() => setQuickTrustDismissed(true)}
                aria-label="Dismiss device authorization banner"
                className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}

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
                spotifyPlaylists={spotifyPlaylists}
                spotifyOAuth={spotifyOAuth}
                state={playbackState}
                settings={settings}
                browserAudioNeedsGesture={browserAudioNeedsGesture}
                onUnlockBrowserAudio={handleUnlockBrowserAudio}
                onSelectStation={handleSelectStation}
                onPlaySpotifyPlaylist={handlePlayFavoriteSpotifyPlaylist}
                onToggleShuffle={(enabled) => void handleToggleShuffle(enabled)}
                onReshuffleSpotifyQueue={handleReshuffleSpotifyQueue}
                reshuffleQuota={reshuffleQuota}
                isAdmin={auth.authenticated && auth.role === 'admin'}
                onRefreshSpotifyQueue={handleRefreshSpotifyQueue}
                onControl={handleControl}
                onVolumeChange={handleVolumeChange}
                onToggleMute={handleToggleMute}
                onQualityChange={handleQualityChange}
                canAccessBackOffice={canAccessBackOffice}
                onOpenBackOffice={() => {
                  setBackOfficeTab('stations');
                  setActiveTab('backoffice');
                }}
                onOpenBackOfficeSpotify={() => {
                  setBackOfficeTab('spotify');
                  setActiveTab('backoffice');
                }}
                onOpenSpotify={() => setActiveTab('spotify')}
                lockScreenEnabled={lockScreenEnabled}
                lockScreenSupported={lockScreenSupported}
                onToggleLockScreen={() => void handleToggleLockScreen()}
                scheduleStatus={scheduleStatus}
                onAdminTurnOnOverride={() => void handleAdminTurnOnOverride(false)}
                permissions={auth.permissions}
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
                isAdmin={auth.authenticated && auth.role === 'admin'}
                canAccessBackOffice={canAccessBackOffice}
                scheduleStatus={scheduleStatus}
                onAdminTurnOnOverride={() => void handleAdminTurnOnOverride(false)}
                onOpenBackOfficeSpotify={() => {
                  setBackOfficeTab('spotify');
                  setActiveTab('backoffice');
                }}
                onSpotifyPlaylistsUpdated={setSpotifyPlaylists}
                onPlaybackUpdated={setPlaybackState}
                onSimulateSpotify={handleSimulateSpotify}
                onReturnToRadio={handleReturnToRadio}
                onNotify={notify}
                permissions={auth.permissions}
              />
            )}

            {activeTab === 'backoffice' && canAccessBackOffice && (
              <BackOfficeView
                auth={auth}
                adminToken={sessionToken}
                stations={stations}
                spotifyPlaylists={spotifyPlaylists}
                spotifyOAuth={spotifyOAuth}
                settings={settings}
                initialTab={backOfficeTab}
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
                onSpotifyOAuthChanged={setSpotifyOAuth}
                onSettingsUpdated={setSettings}
                schedules={schedules}
                scheduleStatus={scheduleStatus}
                onSchedulesUpdated={setSchedules}
                onScheduleStatusUpdated={setScheduleStatus}
                onAdminTurnOnOverride={(playDefault) => void handleAdminTurnOnOverride(playDefault)}
                onAdminFadeOff={() => void handleAdminFadeOff()}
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
                {auth.role !== 'admin' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowAdminModal(true)}
                      className="inline-flex items-center gap-1 text-[#1C1917] dark:text-[#D9D1C5] hover:text-amber-700 dark:hover:text-amber-400 font-medium cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Admin Sign In</span>
                    </button>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                {auth.deviceTrusted && (
                  <>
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
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                >
                  Lock
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowAdminModal(true)}
                className="inline-flex items-center gap-1.5 text-[#5E564C] dark:text-[#A99F91] hover:text-amber-700 dark:hover:text-amber-400 font-medium cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Admin Sign In</span>
              </button>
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
                  Listener PIN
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

      {/* Universal Admin Sign-In / Mandatory 2FA Modal (accessible on authorized listener devices too) */}
      <AdminAuthModal
        open={showAdminModal}
        auth={auth}
        initialPendingToken={pendingAdminToken}
        onClose={() => setShowAdminModal(false)}
        onPendingToken={(token, nextAuth) => {
          setPendingAdminToken(token);
          setAuth(nextAuth);
        }}
        onAuthenticated={({ token, auth: nextAuth, authorizedDeviceLabel }) => {
          setPendingAdminToken(null);
          setSessionToken(token);
          setAuth(nextAuth);
          setQuickTrustDismissed(false);
          setBootstrapRev((n) => n + 1);
          if (authorizedDeviceLabel) {
            notify(`Admin signed in and authorized "${authorizedDeviceLabel}".`);
          } else {
            notify('Signed in with Admin access.');
          }
        }}
      />

      {/* Lightweight Sleep/Wake Schedules Modal for PIN Users with schedules permission */}
      <ListenerSchedulesModal
        open={showListenerSchedules && auth.role === 'user' && auth.permissions.schedules}
        onClose={() => setShowListenerSchedules(false)}
        schedules={schedules}
        scheduleStatus={scheduleStatus}
        sessionToken={sessionToken}
        onSchedulesUpdated={setSchedules}
        onScheduleStatusUpdated={setScheduleStatus}
        onNotify={notify}
      />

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
