import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Disc3,
  ExternalLink,
  ListMusic,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Square,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AudioSettings,
  PlaybackState,
  QueueTrack,
  ScheduleStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  SpotifyReshuffleQuota,
  Station,
  StreamQuality,
  UserPermissions,
} from '../shared/types';
import { VfdSpectrum } from './VfdSpectrum';
import { VfdProgressBar } from './VfdProgressBar';
import { RotaryVolumeKnob } from './RotaryVolumeKnob';
import { SchedulePowerBanner } from './SchedulePowerBanner';

const FALLBACK_ARTWORK = '/src/assets/images/analog_radio_artwork_1797887791771.jpg';

interface TunerViewProps {
  stations: Station[];
  spotifyPlaylists: SpotifyPlaylistPreset[];
  spotifyOAuth: SpotifyOAuthStatus;
  state: PlaybackState;
  settings: AudioSettings;
  browserAudioNeedsGesture: boolean;
  onUnlockBrowserAudio: () => void;
  onSelectStation: (stationId: string) => void;
  onPlaySpotifyPlaylist: (
    playlist: SpotifyPlaylistPreset,
    options?: { shuffle?: boolean }
  ) => Promise<void> | void;
  onToggleShuffle: (enabled: boolean) => void;
  onReshuffleSpotifyQueue: () => Promise<void> | void;
  reshuffleQuota: SpotifyReshuffleQuota;
  isAdmin: boolean;
  onRefreshSpotifyQueue: () => Promise<void> | void;
  onControl: (action: 'pause' | 'resume' | 'stop' | 'next' | 'prev') => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onQualityChange: (quality: StreamQuality) => void;
  canAccessBackOffice: boolean;
  onOpenBackOffice: () => void;
  onOpenBackOfficeSpotify: () => void;
  onOpenSpotify: () => void;
  lockScreenEnabled: boolean;
  lockScreenSupported: boolean;
  onToggleLockScreen: () => void;
  scheduleStatus: ScheduleStatus;
  onAdminTurnOnOverride: () => void;
  permissions?: UserPermissions;
}

type CombinedRow =
  | { kind: 'station'; station: Station; resolvedThumb?: string }
  | { kind: 'playlist'; playlist: SpotifyPlaylistPreset; resolvedThumb?: string };

export const TunerView: React.FC<TunerViewProps> = ({
  stations,
  spotifyPlaylists,
  spotifyOAuth,
  state,
  settings,
  browserAudioNeedsGesture,
  onUnlockBrowserAudio,
  onSelectStation,
  onPlaySpotifyPlaylist,
  onToggleShuffle,
  onReshuffleSpotifyQueue,
  reshuffleQuota,
  isAdmin,
  onRefreshSpotifyQueue,
  onControl,
  onVolumeChange,
  onToggleMute,
  onQualityChange,
  canAccessBackOffice,
  onOpenBackOffice,
  onOpenBackOfficeSpotify,
  onOpenSpotify,
  lockScreenEnabled,
  lockScreenSupported,
  onToggleLockScreen,
  scheduleStatus,
  onAdminTurnOnOverride,
  permissions,
}) => {
  const isLockedBySchedule = !isAdmin && scheduleStatus.powerOffLocked;
  const canPlayback = isAdmin || (permissions?.playback ?? true);
  const canSpotify = isAdmin || (permissions?.spotify ?? true);
  const canVolume = isAdmin || (permissions?.volume ?? true);
  const playbackBlocked = isLockedBySchedule || !canPlayback;
  const spotifyBlocked = isLockedBySchedule || !canSpotify;
  const volumeBlocked = isLockedBySchedule || !canVolume;
  // Favorites is the default Stations view
  const [filterMode, setFilterMode] = useState<'favorites' | 'all'>('favorites');
  const [searchQuery, setSearchQuery] = useState('');
  const [artworkFailed, setArtworkFailed] = useState<string | null>(null);
  const [failedThumbs, setFailedThumbs] = useState<Record<string, true>>({});
  const [playlistLaunchingUri, setPlaylistLaunchingUri] = useState<string | null>(null);

  // Collapsible Master Volume revealing compact slider + live Spotify Queue (Spotify only)
  const [volumeCollapsed, setVolumeCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('borix_volume_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [refreshingQueue, setRefreshingQueue] = useState(false);
  const [reshufflingQueue, setReshufflingQueue] = useState(false);
  const [remainingResetMs, setRemainingResetMs] = useState<number>(0);

  // Anchor renewal countdown to local wall clock to avoid client/Pi clock skew
  useEffect(() => {
    if (reshuffleQuota.resetsAt === null) {
      setRemainingResetMs(0);
      return;
    }

    const serverRemaining = Math.max(0, reshuffleQuota.resetsAt - reshuffleQuota.serverNow);
    if (serverRemaining <= 0) {
      setRemainingResetMs(0);
      return;
    }

    const targetLocalMs = Date.now() + serverRemaining;
    const updateTick = () => {
      setRemainingResetMs(Math.max(0, targetLocalMs - Date.now()));
    };

    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [reshuffleQuota.resetsAt, reshuffleQuota.serverNow, reshuffleQuota.used]);

  const effectiveQuotaExpired =
    reshuffleQuota.resetsAt !== null && remainingResetMs <= 0;
  const effectiveRemaining = effectiveQuotaExpired
    ? reshuffleQuota.limit
    : reshuffleQuota.remaining;
  const effectiveUsed = effectiveQuotaExpired ? 0 : reshuffleQuota.used;
  const reshuffleExhausted = !isAdmin && effectiveRemaining <= 0;

  const formatCountdown = (ms: number): string => {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins > 0) {
      return `${mins}m ${String(secs).padStart(2, '0')}s`;
    }
    return `${secs}s`;
  };

  const handleReshuffleClick = async () => {
    if (reshufflingQueue || reshuffleExhausted || !isSpotify) return;
    setReshufflingQueue(true);
    try {
      await onReshuffleSpotifyQueue();
    } finally {
      setReshufflingQueue(false);
    }
  };

  const toggleVolumeCollapsed = () => {
    setVolumeCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('borix_volume_collapsed', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const markThumbFailed = (url: string) => {
    setFailedThumbs((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  };

  const activeStation = useMemo(
    () => stations.find((s) => s.id === state.stationId) ?? null,
    [stations, state.stationId]
  );

  const isPlaying = state.status === 'playing';
  const isSpotify = state.source === 'spotify';
  const supportsFlac = Boolean(activeStation?.flacStreamUrl) && !isSpotify;
  const shuffleEnabled = Boolean(state.spotify.shuffle);

  // Debounced auto-refresh of Spotify playlist queue after track/playlist/drawer changes,
  // plus gentle periodic polling while Spotify is actively playing so Previous & Up Next stay live.
  useEffect(() => {
    if (!isSpotify || !spotifyOAuth.connected) return;
    const timer = setTimeout(() => {
      void onRefreshSpotifyQueue();
    }, 750);
    return () => clearTimeout(timer);
  }, [
    isSpotify,
    spotifyOAuth.connected,
    volumeCollapsed,
    state.track?.title,
    state.spotify.contextUri,
    onRefreshSpotifyQueue,
  ]);

  useEffect(() => {
    if (!isSpotify || !isPlaying || !spotifyOAuth.connected) return;
    const interval = setInterval(() => {
      void onRefreshSpotifyQueue();
    }, 20_000);
    return () => clearInterval(interval);
  }, [isSpotify, isPlaying, spotifyOAuth.connected, onRefreshSpotifyQueue]);

  const favoriteCount = useMemo(() => {
    const favStations = stations.filter((s) => s.favorite).length;
    const favPlaylists = spotifyPlaylists.filter((p) => p.favorite).length;
    return favStations + favPlaylists;
  }, [stations, spotifyPlaylists]);

  const totalItemsCount = stations.length + spotifyPlaylists.length;

  const combinedRows = useMemo<CombinedRow[]>(() => {
    const q = searchQuery.trim().toLowerCase();

    const stationRows: CombinedRow[] = stations
      .filter((station) => {
        if (filterMode === 'favorites' && !station.favorite) return false;
        if (!q) return true;
        return (
          station.name.toLowerCase().includes(q) ||
          station.genre.toLowerCase().includes(q) ||
          station.description.toLowerCase().includes(q)
        );
      })
      .map((station) => {
        const rpArt =
          station.rpChannel !== null && station.rpChannel !== undefined
            ? state.channelArt?.[station.rpChannel]
            : undefined;
        const activeCover =
          state.source === 'radio' && state.stationId === station.id
            ? state.track?.coverUrl
            : undefined;
        const resolvedThumb = station.thumbnailUrl || activeCover || rpArt;
        return { kind: 'station', station, resolvedThumb };
      });

    const playlistRows: CombinedRow[] = spotifyPlaylists
      .filter((playlist) => {
        if (filterMode === 'favorites' && !playlist.favorite) return false;
        if (!q) return true;
        return (
          playlist.name.toLowerCase().includes(q) ||
          playlist.description.toLowerCase().includes(q) ||
          'spotify playlist'.includes(q)
        );
      })
      .map((playlist) => ({
        kind: 'playlist',
        playlist,
        resolvedThumb: playlist.coverUrl,
      }));

    return [...stationRows, ...playlistRows];
  }, [
    stations,
    spotifyPlaylists,
    filterMode,
    searchQuery,
    state.channelArt,
    state.source,
    state.stationId,
    state.track?.coverUrl,
  ]);

  const liveCoverUrl =
    state.track?.coverUrl && artworkFailed !== state.track.coverUrl
      ? state.track.coverUrl
      : FALLBACK_ARTWORK;

  const outputLabel =
    settings.outputMode === 'usb_dac'
      ? 'USB Audio DAC'
      : settings.outputMode === 'custom' && settings.customAlsaDevice
        ? settings.customAlsaDevice
        : '3.5mm Headphone Jack';

  const primaryTitle = isSpotify
    ? state.track?.title || 'Spotify Connect Session'
    : state.track?.title || activeStation?.name || 'Select a Radio Station';

  const primarySubtitle = isSpotify
    ? [state.track?.artist, state.track?.album].filter(Boolean).join(' — ') ||
      `Casting to ${settings.spotifyDeviceName}`
    : state.track?.artist && state.track.artist !== activeStation?.name
      ? [state.track.artist, state.track.album, state.track.year].filter(Boolean).join(' · ')
      : activeStation?.description || 'Choose a station or favorited playlist below to begin streaming.';

  const trackSeed = `${state.source}:${state.stationId ?? ''}:${state.track?.title ?? ''}:${state.track?.artist ?? ''}`;

  const clampedVol = Math.max(0, Math.min(settings.maxVolume, state.volume));
  const dbLabel =
    state.muted || clampedVol === 0
      ? '-∞ dB'
      : `${(20 * Math.log10(Math.max(0.01, clampedVol / 100))).toFixed(1)} dB`;

  const queueItems: QueueTrack[] = state.queue || [];
  const historyItems: QueueTrack[] = state.history || [];
  const prevTrack: QueueTrack | null = historyItems[0] ?? null;
  const nextTrack: QueueTrack | null = queueItems[0] ?? null;
  const showTrackContextStrip = state.source !== 'idle';
  const showSpotifyQueue = isSpotify && volumeCollapsed;

  const upNextEmptyLabel = isSpotify
    ? !spotifyOAuth.connected
      ? 'Connect Spotify in Back-Office for Up Next'
      : state.queueSourceNote || 'No upcoming track in Spotify queue'
    : activeStation?.rpChannel === null || activeStation?.rpChannel === undefined
      ? 'Not reported by this stream'
      : state.queueSourceNote || 'No upcoming track reported yet';

  const handlePrimaryPlayToggle = () => {
    if (isPlaying) {
      onControl('pause');
    } else if (state.source === 'idle' && stations.length > 0) {
      onSelectStation(stations[0].id);
    } else {
      onControl('resume');
    }
  };

  const handleLaunchFavoritePlaylist = async (playlist: SpotifyPlaylistPreset) => {
    setPlaylistLaunchingUri(playlist.uri);
    try {
      // Shuffle is enabled by default when playing Playlists from Favorites
      await onPlaySpotifyPlaylist(playlist, { shuffle: true });
    } finally {
      setPlaylistLaunchingUri(null);
    }
  };

  const handleManualQueueRefresh = async () => {
    if (!isSpotify) return;
    setRefreshingQueue(true);
    try {
      await onRefreshSpotifyQueue();
    } finally {
      setRefreshingQueue(false);
    }
  };

  return (
    <div className="space-y-6">
      <SchedulePowerBanner
        scheduleStatus={scheduleStatus}
        isAdmin={isAdmin}
        onAdminTurnOnOverride={onAdminTurnOnOverride}
      />

      {/* Browser autoplay recovery notice (only in preview mode if browser blocks audio) */}
      {browserAudioNeedsGesture && state.driverMode === 'browser' && isPlaying && (
        <div className="rounded-xl border border-amber-600/40 dark:border-amber-400/35 bg-amber-50 dark:bg-amber-950/25 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-amber-950 dark:text-amber-200">
            Browser autoplay was paused by your browser policy. Click to hear live stream audio in this preview.
          </p>
          <button
            type="button"
            onClick={onUnlockBrowserAudio}
            className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            Enable Browser Audio
          </button>
        </div>
      )}

      {/* TOP DECK: Combined Head Unit (Album Art + Now Playing Left, Alpine VFD EQ Right, Transport Below) */}
      <section
        aria-label="Now Playing and VFD Spectrum Head Unit"
        className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 space-y-5"
      >
        {/* Unified Black-Glass Radio Faceplate (merged at lg+, split stacked panes below lg) */}
        <div className="flex flex-col gap-3 lg:gap-0 lg:rounded-xl lg:border lg:border-[#2D2722] lg:bg-[#0B0A09] lg:shadow-[inset_0_2px_14px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.04)] lg:overflow-hidden">
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 lg:gap-0 items-stretch">
            {/* Left Pane: Album Art & Now Playing Info */}
            <div className="rounded-lg border border-[#2D2722] bg-[#0B0A09] p-4 sm:p-5 shadow-[inset_0_2px_12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.04)] lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:px-6 lg:py-5 flex flex-col sm:flex-row gap-5 items-start">
              {/* Square Album / Station Artwork */}
              <div className="relative w-36 h-36 sm:w-44 sm:h-44 shrink-0 rounded-lg overflow-hidden border border-[#2A2520] bg-[#141210] shadow-[0_8px_20px_rgba(0,0,0,0.55)]">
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

              {/* Now Playing Metadata */}
              <div className="min-w-0 flex-1 flex flex-col justify-between h-full space-y-2.5">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#9E9589]">
                    <span className="font-mono font-semibold text-[#F4D57D] [text-shadow:0_0_8px_rgba(244,213,125,0.28)]">
                      {isSpotify
                        ? state.spotify.contextName || 'Spotify Connect'
                        : activeStation
                          ? activeStation.name
                          : 'BORIX Receiver'}
                    </span>
                    {state.track?.bitrateLabel && (
                      <>
                        <span aria-hidden="true" className="text-white/25">·</span>
                        <span className="font-mono tabular-nums">{state.track.bitrateLabel}</span>
                      </>
                    )}
                    {isSpotify && shuffleEnabled && (
                      <>
                        <span aria-hidden="true" className="text-white/25">·</span>
                        <span className="font-mono text-[#F4D57D]">Shuffle On</span>
                      </>
                    )}
                  </div>

                  <h1
                    style={{ textWrap: 'balance' }}
                    className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#F5F1EA] leading-tight"
                  >
                    {primaryTitle}
                  </h1>

                  <p className="text-sm text-[#B5ACA0] leading-relaxed line-clamp-3">
                    {primarySubtitle}
                  </p>
                </div>

                <div className="pt-1 space-y-1">
                  {activeStation?.homepageUrl && !isSpotify && (
                    <a
                      href={activeStation.homepageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F4D57D] hover:text-[#FDE68A] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 rounded-sm"
                    >
                      <span>Visit station website</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}

                  {state.lastError && (
                    <p className="text-xs font-medium text-red-400">
                      {state.lastError}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Retro Brushed Vertical Hairline Divider with Subtle Center Calibration Ticks */}
            <div
              aria-hidden="true"
              className="hidden lg:flex relative flex-col items-center justify-center self-stretch w-px my-4 bg-[linear-gradient(to_bottom,transparent,rgba(255,255,255,0.12)_18%,rgba(244,213,125,0.32)_50%,rgba(255,255,255,0.12)_82%,transparent)]"
            >
              <span className="absolute top-1/2 -translate-y-2.5 h-px w-2 bg-white/25" />
              <span className="absolute top-1/2 -translate-y-1/2 h-px w-3.5 bg-[#F4D57D]/60" />
              <span className="absolute top-1/2 translate-y-2.5 h-px w-2 bg-white/25" />
            </div>

            {/* Right Pane: Classic Alpine Multi-Color VFD Spectrum Analyzer */}
            <div className="flex flex-col min-w-0">
              <VfdSpectrum
                status={state.status}
                source={state.source}
                volume={state.volume}
                muted={state.muted}
                trackSeed={trackSeed}
                liveSpectrumEnabled={settings.liveSpectrumEnabled}
                embedded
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
            embedded
          />
        </div>

        {/* Single-Track Previous & Up Next Context Strip (Both Radio & Spotify) */}
        {showTrackContextStrip && (
          <div
            aria-label="Previous and Up Next tracks"
            className="pt-4 border-t border-[#EAE4D8] dark:border-[#2A2520] grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-0"
          >
            {/* Left Slot: Previous Track (1 track max) */}
            <div className="sm:pr-5 min-w-0 flex items-center gap-3">
              <div className="w-10 h-10 rounded-md overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                {prevTrack?.coverUrl && !failedThumbs[prevTrack.coverUrl] ? (
                  <img
                    src={prevTrack.coverUrl}
                    alt={prevTrack.title}
                    referrerPolicy="no-referrer"
                    onError={() => markThumbFailed(prevTrack.coverUrl!)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Disc3 className="w-4 h-4 text-[#8A8074] dark:text-[#786F64]" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[10px] font-mono uppercase tracking-[0.12em] text-[#7A7165] dark:text-[#8E8477]">
                  Previous
                </div>
                {prevTrack ? (
                  <>
                    <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                      {prevTrack.title}
                    </p>
                    <p className="text-[11px] text-[#6B6257] dark:text-[#A1978A] truncate">
                      {prevTrack.artist}
                      {prevTrack.album ? ` · ${prevTrack.album}` : ''}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-[#7A7165] dark:text-[#8E8477] truncate">
                    No previous track yet
                  </p>
                )}
              </div>
            </div>

            {/* Right Slot: Up Next Track (1 track max) */}
            <div className="pt-4 sm:pt-0 sm:pl-5 border-t sm:border-t-0 sm:border-l border-[#EAE4D8] dark:border-[#2A2520] min-w-0 flex items-center gap-3">
              <div className="w-10 h-10 rounded-md overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                {nextTrack?.coverUrl && !failedThumbs[nextTrack.coverUrl] ? (
                  <img
                    src={nextTrack.coverUrl}
                    alt={nextTrack.title}
                    referrerPolicy="no-referrer"
                    onError={() => markThumbFailed(nextTrack.coverUrl!)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Disc3 className="w-4 h-4 text-[#8A8074] dark:text-[#786F64]" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div
                  className={`text-[10px] font-mono uppercase tracking-[0.12em] ${
                    nextTrack
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-[#7A7165] dark:text-[#8E8477]'
                  }`}
                >
                  Up Next
                </div>
                {nextTrack ? (
                  <>
                    <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                      {nextTrack.title}
                    </p>
                    <p className="text-[11px] text-[#6B6257] dark:text-[#A1978A] truncate">
                      {nextTrack.artist}
                      {nextTrack.album ? ` · ${nextTrack.album}` : ''}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-[#7A7165] dark:text-[#8E8477] truncate">
                    {upNextEmptyLabel}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Bottom Head-Unit Transport & Quality Bar */}
        <div className="pt-5 border-t border-[#EAE4D8] dark:border-[#2A2520] flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onControl('prev')}
              disabled={playbackBlocked || (!isSpotify && stations.length < 2)}
              aria-label={isSpotify ? 'Previous track' : 'Previous station'}
              className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handlePrimaryPlayToggle}
              disabled={playbackBlocked || (stations.length === 0 && !isSpotify)}
              className="h-11 px-6 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] font-semibold text-sm flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={() => onControl('stop')}
              disabled={playbackBlocked || state.status === 'stopped'}
              aria-label="Stop playback"
              className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
            >
              <Square className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => onControl('next')}
              disabled={playbackBlocked || (!isSpotify && stations.length < 2)}
              aria-label={isSpotify ? 'Next track' : 'Next station'}
              className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
            </button>

            {/* Spotify Shuffle Toggle */}
            {isSpotify && (
              <button
                type="button"
                disabled={spotifyBlocked}
                onClick={() => onToggleShuffle(!shuffleEnabled)}
                aria-pressed={shuffleEnabled}
                aria-label={shuffleEnabled ? 'Turn shuffle off' : 'Turn shuffle on'}
                className={`h-11 px-3.5 rounded-lg border text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                  shuffleEnabled
                    ? 'border-amber-600/60 dark:border-amber-400/60 bg-amber-600/12 dark:bg-amber-400/15 text-amber-800 dark:text-amber-300'
                    : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#5E564C] dark:text-[#A99F91] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60'
                }`}
              >
                <Shuffle className="w-4 h-4" />
                <span>{shuffleEnabled ? 'Shuffle: On' : 'Shuffle'}</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Optional Lock Screen Remote Toggle (Media Session API + silent mobile audio bridge) */}
            {lockScreenSupported && (
              <button
                type="button"
                onClick={onToggleLockScreen}
                aria-pressed={lockScreenEnabled}
                title="Keep Raspberry Pi Now Playing artwork and media controls active on your phone lock screen"
                className={`h-9 px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  lockScreenEnabled
                    ? 'border-amber-600/60 dark:border-amber-400/60 bg-amber-600/10 dark:bg-amber-400/15 text-amber-800 dark:text-amber-300'
                    : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#5E564C] dark:text-[#A99F91] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>{lockScreenEnabled ? 'Lock Screen Remote: On' : 'Lock Screen Remote'}</span>
              </button>
            )}

            {/* Stream Quality Segmented Switch */}
            {supportsFlac ? (
              <div
                role="group"
                aria-label="Stream audio quality"
                className="flex items-center gap-1 p-1 rounded-lg bg-[#F1ECE2] dark:bg-[#141210] border border-[#E3DDD2] dark:border-[#2C2722]"
              >
                <button
                  type="button"
                  disabled={playbackBlocked}
                  onClick={() => onQualityChange('aac')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${
                    state.quality === 'aac'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  AAC 320k
                </button>
                <button
                  type="button"
                  disabled={playbackBlocked}
                  onClick={() => onQualityChange('flac')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${
                    state.quality === 'flac'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  FLAC Lossless
                </button>
              </div>
            ) : (
              <div className="text-xs text-[#6B6257] dark:text-[#A1978A] font-mono tabular-nums">
                {isSpotify
                  ? `Spotify Connect · ${settings.spotifyDeviceName}`
                  : 'Select a station to stream'}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* LOWER DECK: Stations & Favorites (Left 7 Cols) + Collapsible Master Volume & Queue (Right 5 Cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left 7 Columns: Radio Stations & Favorited Spotify Playlists */}
        <section
          aria-label="Stations and Favorited Spotify Playlists"
          className="lg:col-span-7 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 flex flex-col"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <div>
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Stations
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                {filterMode === 'favorites'
                  ? 'Starred radio stations and Spotify playlists (playlists play shuffled)'
                  : 'Click any station or playlist to tune immediately'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* Search input */}
              <div className="relative">
                <Search className="w-4 h-4 text-[#7D7468] dark:text-[#968C7F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter favorites..."
                  aria-label="Filter stations and playlists"
                  className="h-9 pl-9 pr-3 w-44 sm:w-48 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] placeholder:text-[#887F73] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              {/* Segmented Favorites (Default) / All filter */}
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F1ECE2] dark:bg-[#141210] border border-[#E3DDD2] dark:border-[#2C2722]">
                <button
                  type="button"
                  onClick={() => setFilterMode('favorites')}
                  className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    filterMode === 'favorites'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  Favorites ({favoriteCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    filterMode === 'all'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  All ({totalItemsCount})
                </button>
              </div>
            </div>
          </div>

          {combinedRows.length === 0 ? (
            <div className="flex-1 py-12 flex flex-col items-center justify-center text-center space-y-3">
              <Radio className="w-7 h-7 text-[#8A8074] dark:text-[#786F64]" />
              <p className="text-sm text-[#5E564C] dark:text-[#A99F91]">
                {totalItemsCount === 0
                  ? 'No radio stations or playlists configured yet.'
                  : filterMode === 'favorites' && !searchQuery.trim()
                    ? 'No stations or Spotify playlists are starred as Favorites yet.'
                    : 'No stations or playlists match your current filter.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {filterMode === 'favorites' && totalItemsCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilterMode('all')}
                    className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] cursor-pointer"
                  >
                    Show All Stations
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenSpotify}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold cursor-pointer"
                >
                  Star Spotify Playlists
                </button>
                {stations.length === 0 && canAccessBackOffice && (
                  <button
                    type="button"
                    onClick={onOpenBackOffice}
                    className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] cursor-pointer"
                  >
                    Add Stations in Back-Office
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E] flex-1">
              {combinedRows.map((row) => {
                if (row.kind === 'station') {
                  const { station, resolvedThumb } = row;
                  const isSelected = state.source === 'radio' && state.stationId === station.id;
                  const isStationPlaying = isSelected && state.status === 'playing';
                  const showThumb = Boolean(resolvedThumb && !failedThumbs[resolvedThumb]);

                  return (
                    <button
                      key={`st-${station.id}`}
                      type="button"
                      disabled={playbackBlocked}
                      onClick={() => onSelectStation(station.id)}
                      className={`w-full text-left py-3.5 px-3 -mx-3 rounded-lg flex items-center justify-between gap-4 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                        isSelected
                          ? 'bg-[#F8F3E8] dark:bg-[#241F19]'
                          : 'hover:bg-[#F7F4EE] dark:hover:bg-[#211D19]'
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        {/* Station Thumbnail */}
                        <div className="w-11 h-11 rounded-lg overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                          {showThumb && resolvedThumb ? (
                            <img
                              src={resolvedThumb}
                              alt={station.name}
                              referrerPolicy="no-referrer"
                              onError={() => markThumbFailed(resolvedThumb)}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Radio
                              className={`w-4 h-4 ${
                                isSelected
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-[#7A7165] dark:text-[#8E8477]'
                              }`}
                            />
                          )}
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-sm text-[#1C1917] dark:text-[#F5F1EA] truncate">
                              {station.name}
                            </span>
                            {station.favorite && (
                              <Star
                                aria-label="Favorite"
                                className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 fill-amber-600 dark:fill-amber-400 shrink-0"
                              />
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#6B6257] dark:text-[#A1978A]">
                            <span>{station.genre}</span>
                            {station.flacStreamUrl && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">FLAC</span>
                              </>
                            )}
                            {station.rpChannel !== null && station.rpChannel !== undefined && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Up Next</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className={`text-xs font-medium whitespace-nowrap ${
                            isStationPlaying
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : isSelected
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-[#7A7165] dark:text-[#8E8477]'
                          }`}
                        >
                          {isStationPlaying ? 'Playing' : isSelected ? 'Paused' : 'Play'}
                        </span>
                        <span
                          className={`w-9 h-9 rounded-lg flex items-center justify-center border transition-colors ${
                            isStationPlaying
                              ? 'border-amber-600/50 bg-amber-600 text-white dark:bg-amber-500 dark:text-[#141210]'
                              : 'border-[#DFD8CA] dark:border-[#322C26] text-[#4E473E] dark:text-[#B8AFA3]'
                          }`}
                        >
                          {isStationPlaying ? (
                            <Disc3 className="w-4 h-4" />
                          ) : (
                            <Play className="w-4 h-4" />
                          )}
                        </span>
                      </div>
                    </button>
                  );
                }

                // Spotify Playlist Row
                const { playlist, resolvedThumb } = row;
                const isSelected =
                  state.source === 'spotify' && state.spotify.contextUri === playlist.uri;
                const isPlaylistPlaying = isSelected && state.status === 'playing';
                const isLaunching = playlistLaunchingUri === playlist.uri;
                const showThumb = Boolean(resolvedThumb && !failedThumbs[resolvedThumb]);

                return (
                  <button
                    key={`sp-${playlist.id}`}
                    type="button"
                    disabled={isLaunching || spotifyBlocked}
                    onClick={() => void handleLaunchFavoritePlaylist(playlist)}
                    className={`w-full text-left py-3.5 px-3 -mx-3 rounded-lg flex items-center justify-between gap-4 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-[#F8F3E8] dark:bg-[#241F19]'
                        : 'hover:bg-[#F7F4EE] dark:hover:bg-[#211D19]'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {/* Spotify Playlist Cover Thumbnail */}
                      <div className="w-11 h-11 rounded-lg overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                        {showThumb && resolvedThumb ? (
                          <img
                            src={resolvedThumb}
                            alt={playlist.name}
                            referrerPolicy="no-referrer"
                            onError={() => markThumbFailed(resolvedThumb)}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <ListMusic
                            className={`w-4 h-4 ${
                              isSelected
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-[#1C1917] dark:text-[#F5F1EA] truncate">
                            {playlist.name}
                          </span>
                          {playlist.favorite && (
                            <Star
                              aria-label="Favorite"
                              className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 fill-amber-600 dark:fill-amber-400 shrink-0"
                            />
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#6B6257] dark:text-[#A1978A]">
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            Spotify Playlist
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>Shuffle</span>
                          {playlist.description && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[200px]">{playlist.description}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={`text-xs font-medium whitespace-nowrap ${
                          isPlaylistPlaying
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : isSelected
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-[#7A7165] dark:text-[#8E8477]'
                        }`}
                      >
                        {isLaunching
                          ? 'Starting...'
                          : isPlaylistPlaying
                            ? 'Playing'
                            : isSelected
                              ? 'Paused'
                              : 'Shuffle'}
                      </span>
                      <span
                        className={`w-9 h-9 rounded-lg flex items-center justify-center border transition-colors ${
                          isPlaylistPlaying
                            ? 'border-amber-600/50 bg-amber-600 text-white dark:bg-amber-500 dark:text-[#141210]'
                            : 'border-[#DFD8CA] dark:border-[#322C26] text-[#4E473E] dark:text-[#B8AFA3]'
                        }`}
                      >
                        {isPlaylistPlaying ? (
                          <Disc3 className="w-4 h-4" />
                        ) : (
                          <Shuffle className="w-4 h-4" />
                        )}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 5 Columns: Master Volume (Spotify-Only Collapsible Queue) */}
        <section
          aria-label={isSpotify ? 'Master Volume and Spotify Queue' : 'Master Volume'}
          className="lg:col-span-5 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 flex flex-col justify-between"
        >
          {/* Card Header — Queue toggle appears only during Spotify playback */}
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Master Volume
              </h2>
              {!showSpotifyQueue && (
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  Drag dial, scroll wheel, or use fine steps
                </p>
              )}
            </div>

            {isSpotify && (
              <button
                type="button"
                onClick={toggleVolumeCollapsed}
                aria-expanded={!showSpotifyQueue}
                className="h-8 px-2.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                {showSpotifyQueue ? (
                  <>
                    <ChevronDown className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                    <span>Show Dial</span>
                  </>
                ) : (
                  <>
                    <ChevronUp className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                    <span>
                      Queue{queueItems.length > 0 ? ` (${queueItems.length})` : ''}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>

          {!showSpotifyQueue ? (
            <>
              {/* Expanded Rotary Dial View */}
              <div
                aria-disabled={volumeBlocked}
                className={`py-6 flex items-center justify-center ${
                  volumeBlocked ? 'pointer-events-none opacity-50' : ''
                }`}
              >
                <RotaryVolumeKnob
                  volume={state.volume}
                  maxVolume={settings.maxVolume}
                  muted={state.muted}
                  onChangeVolume={onVolumeChange}
                  onToggleMute={onToggleMute}
                />
              </div>

              <div className="pt-4 border-t border-[#EAE4D8] dark:border-[#2A2520] flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <span className="text-[#6B6257] dark:text-[#A1978A]">Output Target</span>
                  <p className="font-medium text-[#1C1917] dark:text-[#F5F1EA] truncate mt-0.5">
                    {outputLabel} · {state.driverMode === 'alsa' ? 'Pi Audio' : 'Preview'}
                  </p>
                </div>
                {canAccessBackOffice && (
                  <button
                    type="button"
                    onClick={onOpenBackOffice}
                    className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Configure Output
                  </button>
                )}
              </div>
            </>
          ) : (
            /* Collapsed View (Spotify Only): Compact Volume Slider + Spotify Queue Underneath */
            <div className="flex-1 flex flex-col pt-4 space-y-5">
              {/* Compact Volume Slider */}
              <div className="space-y-2">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={volumeBlocked}
                    onClick={onToggleMute}
                    aria-label={state.muted ? 'Unmute' : 'Mute'}
                    className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${
                      state.muted
                        ? 'border-amber-600/50 bg-amber-600/10 text-amber-800 dark:text-amber-300'
                        : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60'
                    }`}
                  >
                    {state.muted ? (
                      <VolumeX className="w-4 h-4" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </button>

                  <input
                    type="range"
                    disabled={volumeBlocked}
                    min={0}
                    max={settings.maxVolume}
                    value={state.muted ? 0 : clampedVol}
                    onChange={(e) => onVolumeChange(Number(e.target.value))}
                    aria-label="Master Volume slider"
                    className="flex-1 accent-amber-600 dark:accent-amber-400 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  />

                  <span className="w-12 text-right font-mono tabular-nums text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA] shrink-0">
                    {state.muted ? 'MUTE' : `${clampedVol}%`}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#6B6257] dark:text-[#9A9083]">
                  <span>{outputLabel}</span>
                  <span>{dbLabel}</span>
                </div>
              </div>

              {/* Spotify Queue Underneath */}
              <div className="flex-1 flex flex-col pt-4 border-t border-[#EAE4D8] dark:border-[#2A2520] space-y-3 min-h-[260px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h3 className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA] whitespace-nowrap">
                      Spotify Queue
                    </h3>
                    <span className="text-[11px] font-mono tabular-nums text-[#6B6257] dark:text-[#A1978A] truncate">
                      · {queueItems.length} upcoming
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleReshuffleClick()}
                      disabled={spotifyBlocked || reshufflingQueue || reshuffleExhausted}
                      title={
                        reshuffleExhausted
                          ? `Reshuffles auto-renew in ${formatCountdown(remainingResetMs)}`
                          : isAdmin
                            ? 'Reshuffle upcoming Spotify queue (Admin unlimited)'
                            : `Reshuffle upcoming Spotify queue (${effectiveRemaining} of ${reshuffleQuota.limit} left)`
                      }
                      aria-label={
                        reshuffleExhausted
                          ? `Reshuffle limit reached. Auto-renews in ${formatCountdown(remainingResetMs)}`
                          : 'Reshuffle Spotify queue'
                      }
                      className="h-8 px-2.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-[#1C1917] dark:text-[#F5F1EA] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Shuffle
                        className={`w-3.5 h-3.5 text-amber-700 dark:text-amber-400 ${
                          reshufflingQueue ? 'animate-spin' : ''
                        }`}
                      />
                      <span>{reshufflingQueue ? 'Shuffling...' : 'Reshuffle'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleManualQueueRefresh()}
                      disabled={refreshingQueue}
                      aria-label="Refresh Spotify queue"
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer shrink-0"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${refreshingQueue ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>
                </div>

                {/* Reshuffle Allowance Warning / Status Strip */}
                {isAdmin ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#6B6257] dark:text-[#A1978A]">
                    <span className="text-amber-700 dark:text-amber-400 font-medium">
                      Admin · Unlimited reshuffles
                    </span>
                    {effectiveUsed > 0 && remainingResetMs > 0 && (
                      <span>
                        Listeners: {effectiveRemaining}/{reshuffleQuota.limit} · Renews in{' '}
                        {formatCountdown(remainingResetMs)}
                      </span>
                    )}
                  </div>
                ) : effectiveRemaining <= 0 ? (
                  <div
                    role="status"
                    className="rounded-lg border border-red-300/80 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/30 px-3 py-2 flex items-start gap-2 text-xs text-red-800 dark:text-red-300"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span className="font-mono tabular-nums text-[11px] leading-snug">
                      No reshuffles left · Auto-renews in {formatCountdown(remainingResetMs)}
                    </span>
                  </div>
                ) : effectiveUsed > 0 && remainingResetMs > 0 ? (
                  <div
                    role="status"
                    className="rounded-lg border border-amber-300/80 dark:border-amber-500/35 bg-amber-50/90 dark:bg-amber-950/25 px-3 py-2 flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
                    <span className="font-mono tabular-nums text-[11px] leading-snug">
                      {effectiveRemaining} of {reshuffleQuota.limit} reshuffles left · Renews in{' '}
                      {formatCountdown(remainingResetMs)}
                    </span>
                  </div>
                ) : (
                  <p className="text-[11px] font-mono tabular-nums text-[#6B6257] dark:text-[#9A9083]">
                    {reshuffleQuota.limit} reshuffles available per {reshuffleQuota.windowMinutes} min
                  </p>
                )}

                {queueItems.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-center py-6 px-3 space-y-2">
                    <ListMusic className="w-6 h-6 text-[#8A8074] dark:text-[#786F64]" />
                    <p className="text-xs text-[#6B6257] dark:text-[#A1978A] leading-relaxed max-w-xs">
                      {!spotifyOAuth.connected
                        ? 'Connect your Spotify account in Back-Office → Spotify to load the live Spotify queue.'
                        : state.queueSourceNote || 'No upcoming tracks in the Spotify queue right now.'}
                    </p>
                    {!spotifyOAuth.connected && canAccessBackOffice && (
                      <button
                        type="button"
                        onClick={onOpenBackOfficeSpotify}
                        className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        Open Back-Office → Spotify
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E] max-h-[300px] overflow-y-auto pr-1">
                    {queueItems.map((item, idx) => {
                      const showCover = Boolean(item.coverUrl && !failedThumbs[item.coverUrl]);
                      return (
                        <div
                          key={`spotify-queue-${item.id}-${idx}`}
                          className="py-2.5 flex items-center gap-3"
                        >
                          <span className="w-5 shrink-0 font-mono tabular-nums text-[11px] text-[#847A6E] dark:text-[#7B7267]">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <div className="w-9 h-9 rounded-md overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                            {showCover && item.coverUrl ? (
                              <img
                                src={item.coverUrl}
                                alt={item.title}
                                referrerPolicy="no-referrer"
                                onError={() => markThumbFailed(item.coverUrl!)}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Disc3 className="w-3.5 h-3.5 text-[#8A8074] dark:text-[#786F64]" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-[#6B6257] dark:text-[#A1978A] truncate">
                              {item.artist}
                              {item.album ? ` · ${item.album}` : ''}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {state.queueSourceNote && queueItems.length > 0 && (
                  <p className="text-[11px] font-mono text-[#7A7165] dark:text-[#8E8477] pt-1">
                    {state.queueSourceNote}
                  </p>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
