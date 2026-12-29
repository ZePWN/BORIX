import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Disc3,
  ListMusic,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Speaker,
  Square,
  Star,
} from 'lucide-react';
import type {
  AudioSettings,
  PlaybackState,
  ScheduleStatus,
  SoloistStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  SpotifyWebPlaylist,
  UserPermissions,
} from '../shared/types';
import { borixApi } from '../lib/api';
import { SchedulePowerBanner } from './SchedulePowerBanner';

const SPOTIFY_HERO_IMAGE = '/src/assets/images/spotify_hifi_receiver_1797887793626.jpg';

interface SpotifyViewProps {
  state: PlaybackState;
  settings: AudioSettings;
  soloist: SoloistStatus;
  spotifyOAuth: SpotifyOAuthStatus;
  spotifyPlaylists: SpotifyPlaylistPreset[];
  sessionToken: string | null;
  isAdmin: boolean;
  canAccessBackOffice: boolean;
  scheduleStatus: ScheduleStatus;
  onAdminTurnOnOverride: () => void;
  onOpenBackOfficeSpotify: () => void;
  onSpotifyPlaylistsUpdated: (next: SpotifyPlaylistPreset[]) => void;
  onPlaybackUpdated: (next: PlaybackState) => void;
  onSimulateSpotify: (action: 'connect' | 'pause' | 'disconnect') => void;
  onReturnToRadio: () => void;
  onNotify: (message: string) => void;
  permissions?: UserPermissions;
}

export const SpotifyView: React.FC<SpotifyViewProps> = ({
  state,
  settings,
  soloist,
  spotifyOAuth,
  spotifyPlaylists,
  sessionToken,
  isAdmin,
  canAccessBackOffice,
  scheduleStatus,
  onAdminTurnOnOverride,
  onOpenBackOfficeSpotify,
  onSpotifyPlaylistsUpdated,
  onPlaybackUpdated,
  onSimulateSpotify,
  onReturnToRadio,
  onNotify,
  permissions,
}) => {
  const isLockedBySchedule = !isAdmin && scheduleStatus.powerOffLocked;
  const spotifyBlocked = isLockedBySchedule || (!isAdmin && !(permissions?.spotify ?? true));
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [userPlaylists, setUserPlaylists] = useState<SpotifyWebPlaylist[]>([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [playlistSearch, setPlaylistSearch] = useState('');
  const [playBusy, setPlayBusy] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [togglingFavUri, setTogglingFavUri] = useState<string | null>(null);

  const isSpotifyActive = state.source === 'spotify';
  const isPlaying = isSpotifyActive && state.status === 'playing';
  const isPaused = isSpotifyActive && state.status === 'paused';

  const outputLabel =
    settings.outputMode === 'usb_dac'
      ? 'USB Audio DAC'
      : settings.outputMode === 'custom' && settings.customAlsaDevice
        ? settings.customAlsaDevice
        : 'Raspberry Pi 3.5mm Aux / Headphone Jack';

  const loadUserPlaylists = useCallback(async () => {
    setLoadingPlaylists(true);
    setLibraryError(null);
    try {
      const res = await borixApi.getUserSpotifyPlaylists(sessionToken);
      setUserPlaylists(res.playlists);
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : 'Unable to fetch Spotify playlists.');
    } finally {
      setLoadingPlaylists(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    if (spotifyOAuth.connected) {
      void loadUserPlaylists();
    } else {
      setUserPlaylists([]);
      setLibraryError(null);
    }
  }, [spotifyOAuth.connected, loadUserPlaylists]);

  const handlePlayPlaylist = async (payload: { uri: string; name?: string; coverUrl?: string }) => {
    setPlayError(null);
    setPlayBusy(true);
    try {
      const res = await borixApi.playSpotifyPlaylist(payload, sessionToken);
      onPlaybackUpdated(res.state);
      onNotify(
        `Playing ${payload.name || 'Spotify playlist'} via ${
          res.via === 'soloist' ? 'Spotify Soloist (Pi Aux)' : 'Spotify Connect'
        }.`
      );
    } catch (err) {
      setPlayError(err instanceof Error ? err.message : 'Could not start playlist playback.');
    } finally {
      setPlayBusy(false);
    }
  };

  const favoritedUriSet = useMemo(
    () => new Set(spotifyPlaylists.filter((p) => p.favorite).map((p) => p.uri)),
    [spotifyPlaylists]
  );

  const handleToggleFavorite = async (payload: {
    uri: string;
    name: string;
    description?: string;
    coverUrl?: string;
    source?: 'backoffice' | 'spotify_library';
  }) => {
    if (!isAdmin) return;
    setTogglingFavUri(payload.uri);
    try {
      const res = await borixApi.toggleSpotifyFavorite(payload, sessionToken);
      onSpotifyPlaylistsUpdated(res.spotifyPlaylists);
      onNotify(
        res.favorited
          ? `Added "${payload.name}" to Tuner Favorites.`
          : `Removed "${payload.name}" from Tuner Favorites.`
      );
    } catch (err) {
      setPlayError(err instanceof Error ? err.message : 'Could not update Favorites.');
    } finally {
      setTogglingFavUri(null);
    }
  };

  const filteredUserPlaylists = useMemo(() => {
    const q = playlistSearch.trim().toLowerCase();
    if (!q) return userPlaylists;
    return userPlaylists.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.ownerName.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
  }, [playlistSearch, userPlaylists]);

  return (
    <div className="space-y-6">
      <SchedulePowerBanner
        scheduleStatus={scheduleStatus}
        isAdmin={isAdmin}
        onAdminTurnOnOverride={onAdminTurnOnOverride}
      />

      {/* Editorial Hardware Hero Banner */}
      <section className="relative rounded-xl overflow-hidden border border-[#DFD8CA] dark:border-[#2E2924] bg-[#1A1714]">
        <div className="relative h-60 sm:h-68 w-full">
          <img
            src={SPOTIFY_HERO_IMAGE}
            alt="BORIX Hi-Fi receiver and walnut bookshelf speaker"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#12100E]/95 via-[#12100E]/65 to-[#12100E]/25" />

          <div className="absolute inset-0 p-6 sm:p-8 flex flex-col justify-end">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-amber-300 mb-2">
              <span>Spotify Soloist</span>
              <span aria-hidden="true">·</span>
              <span>{soloist.connected ? 'Daemon Connected' : 'Local WebSocket Ready'}</span>
              <span aria-hidden="true">·</span>
              <span>{outputLabel}</span>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-1">
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#F7F3EC] tracking-tight">
                  Spotify Soloist on{' '}
                  <span className="font-extrabold tracking-[0.12em] uppercase">
                    {settings.spotifyDeviceName}
                  </span>
                </h1>
                <p className="text-sm text-[#D6CEC2] max-w-2xl">
                  Play Spotify playlists directly through your Raspberry Pi&apos;s 3.5mm aux jack or USB DAC.
                  Active internet radio pauses automatically when Spotify starts.
                </p>
              </div>

              {isSpotifyActive && (
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={onReturnToRadio}
                    className="px-4 py-2.5 rounded-lg border border-white/25 bg-black/40 hover:bg-black/60 text-[#F7F3EC] font-medium text-xs whitespace-nowrap shrink-0 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Radio className="w-4 h-4" />
                    <span>Back to Radio</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {libraryError && (
        <div className="rounded-xl border border-red-600/35 bg-red-50 dark:bg-red-950/25 px-5 py-3.5 text-xs font-medium text-red-800 dark:text-red-300">
          {libraryError}
        </div>
      )}

      {playError && (
        <div className="rounded-xl border border-amber-600/40 bg-amber-50 dark:bg-amber-950/25 px-5 py-3.5 text-xs font-medium text-amber-950 dark:text-amber-200">
          {playError}
        </div>
      )}

      {/* Main 2-Column Spotify Playlists & Soloist Deck */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Saved & Pinned Playlists + Your Spotify Playlists */}
        <div className="lg:col-span-7 space-y-6">
          {/* Saved & Pinned Playlists */}
          {spotifyPlaylists.length > 0 && (
            <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4">
              <div className="pb-3 border-b border-[#EAE4D8] dark:border-[#2A2520]">
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Saved &amp; Pinned Playlists ({spotifyPlaylists.length})
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  {isAdmin
                    ? 'Star any playlist to show it in Tuner Favorites (plays shuffled by default)'
                    : 'Curated playlists ready to play on BORIX'}
                </p>
              </div>

              <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
                {spotifyPlaylists.map((preset) => (
                  <div
                    key={preset.id}
                    className="py-3.5 flex items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-md overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                        {preset.coverUrl ? (
                          <img
                            src={preset.coverUrl}
                            alt={preset.name}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <ListMusic className="w-4 h-4 text-[#8A8074]" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-sm text-[#1C1917] dark:text-[#F5F1EA] truncate">
                          {preset.name}
                        </p>
                        <p className="text-xs text-[#6B6257] dark:text-[#A1978A] truncate mt-0.5">
                          {preset.description || preset.uri}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={togglingFavUri === preset.uri}
                          onClick={() =>
                            void handleToggleFavorite({
                              uri: preset.uri,
                              name: preset.name,
                              description: preset.description,
                              coverUrl: preset.coverUrl,
                              source: preset.source || 'backoffice',
                            })
                          }
                          aria-label={
                            preset.favorite
                              ? `Remove ${preset.name} from Tuner Favorites`
                              : `Add ${preset.name} to Tuner Favorites`
                          }
                          aria-pressed={preset.favorite}
                          className="w-9 h-9 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] cursor-pointer"
                        >
                          <Star
                            className={`w-4 h-4 ${
                              preset.favorite
                                ? 'text-amber-600 dark:text-amber-400 fill-amber-600 dark:fill-amber-400'
                                : ''
                            }`}
                          />
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={playBusy || spotifyBlocked}
                        onClick={() =>
                          void handlePlayPlaylist({
                            uri: preset.uri,
                            name: preset.name,
                            coverUrl: preset.coverUrl,
                          })
                        }
                        className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                        <span>Play</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Connected Spotify Account Library Playlists */}
          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <div>
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Your Spotify Playlists
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  {spotifyOAuth.connected
                    ? isAdmin
                      ? `Connected permanently as ${spotifyOAuth.displayName || 'Spotify listener'} · Play or star into Tuner Favorites`
                      : `Connected as ${spotifyOAuth.displayName || 'Spotify listener'} · View only (Admin required to play or star)`
                    : canAccessBackOffice
                      ? 'Connect your Spotify account in Back-Office to browse your library here'
                      : 'Spotify account is managed by an Admin in Back-Office'}
                </p>
              </div>

              {spotifyOAuth.connected && (
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#7D7468] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={playlistSearch}
                      onChange={(e) => setPlaylistSearch(e.target.value)}
                      placeholder="Filter playlists..."
                      aria-label="Filter Spotify playlists"
                      className="h-8 pl-8 pr-3 w-40 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadUserPlaylists()}
                    disabled={loadingPlaylists}
                    aria-label="Refresh playlists"
                    className="h-8 w-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingPlaylists ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              )}
            </div>

            {!spotifyOAuth.connected ? (
              <div className="py-8 text-center space-y-3">
                <ListMusic className="w-7 h-7 mx-auto text-[#8A8074] dark:text-[#786F64]" />
                <p className="text-sm text-[#5E564C] dark:text-[#A99F91] max-w-md mx-auto">
                  {canAccessBackOffice
                    ? 'Connect your Spotify account in Back-Office under Spotify. BORIX encrypts and remembers it across every signed-in device and restart.'
                    : 'No Spotify account is connected yet. Ask an Admin to link Spotify in Back-Office.'}
                </p>
                {canAccessBackOffice && (
                  <button
                    type="button"
                    onClick={onOpenBackOfficeSpotify}
                    className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Open Back-Office</span>
                  </button>
                )}
              </div>
            ) : loadingPlaylists && userPlaylists.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
                Loading your Spotify playlists...
              </div>
            ) : filteredUserPlaylists.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
                No playlists found.
              </div>
            ) : (
              <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E] max-h-[460px] overflow-y-auto pr-1">
                {filteredUserPlaylists.map((playlist) => {
                  const isFav = favoritedUriSet.has(playlist.uri);
                  return (
                    <div
                      key={playlist.id}
                      className="py-3 flex items-center justify-between gap-3.5"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-md overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#141210] shrink-0 flex items-center justify-center">
                          {playlist.coverUrl ? (
                            <img
                              src={playlist.coverUrl}
                              alt={playlist.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <ListMusic className="w-4 h-4 text-[#8A8074]" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-sm text-[#1C1917] dark:text-[#F5F1EA] truncate">
                            {playlist.name}
                          </p>
                          <p className="text-xs text-[#6B6257] dark:text-[#A1978A] truncate tabular-nums">
                            {playlist.ownerName} · {playlist.trackCount} tracks
                          </p>
                        </div>
                      </div>

                      {isAdmin && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={togglingFavUri === playlist.uri}
                            onClick={() =>
                              void handleToggleFavorite({
                                uri: playlist.uri,
                                name: playlist.name,
                                description:
                                  playlist.description ||
                                  `${playlist.ownerName} · ${playlist.trackCount} tracks`,
                                coverUrl: playlist.coverUrl,
                                source: 'spotify_library',
                              })
                            }
                            aria-label={
                              isFav
                                ? `Remove ${playlist.name} from Tuner Favorites`
                                : `Star ${playlist.name} into Tuner Favorites`
                            }
                            aria-pressed={isFav}
                            className="w-9 h-9 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] cursor-pointer"
                          >
                            <Star
                              className={`w-4 h-4 ${
                                isFav
                                  ? 'text-amber-600 dark:text-amber-400 fill-amber-600 dark:fill-amber-400'
                                  : ''
                              }`}
                            />
                          </button>

                          <button
                            type="button"
                            disabled={playBusy || spotifyBlocked}
                            onClick={() =>
                              void handlePlayPlaylist({
                                uri: playlist.uri,
                                name: playlist.name,
                                coverUrl: playlist.coverUrl,
                              })
                            }
                            className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                            <span>Play</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right 5 Cols: Live Soloist Receiver Status & Preview Tester */}
        <section className="lg:col-span-5 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <div className="flex items-center gap-2.5">
              <Speaker className="w-5 h-5 text-amber-700 dark:text-amber-400" />
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Soloist Receiver
              </h2>
            </div>
            <span
              className={`text-xs font-mono font-medium ${
                isPlaying
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : soloist.connected
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-[#6B6257] dark:text-[#A1978A]'
              }`}
            >
              {isPlaying
                ? 'Playing'
                : isPaused
                  ? 'Paused'
                  : soloist.connected
                    ? 'Soloist Online'
                    : 'Standby'}
            </span>
          </div>

          {isSpotifyActive ? (
            <div className="space-y-1.5">
              <p className="text-xs font-mono text-[#6B6257] dark:text-[#A1978A]">
                Active on {settings.spotifyDeviceName}
              </p>
              <p className="font-display text-xl font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                {state.spotify.title || 'Spotify Playback Active'}
              </p>
              <p className="text-sm text-[#575047] dark:text-[#B5ACA0]">
                {[state.spotify.artist, state.spotify.album].filter(Boolean).join(' — ') ||
                  'Playing through Raspberry Pi audio output'}
              </p>
            </div>
          ) : (
            <p className="text-sm text-[#575047] dark:text-[#B5ACA0] leading-relaxed">
              Spotify Soloist exposes your Raspberry Pi&apos;s 3.5mm aux jack or USB DAC as{' '}
              <strong className="font-display font-extrabold uppercase tracking-wider text-[#1C1917] dark:text-[#F5F1EA]">
                {settings.spotifyDeviceName}
              </strong>
              . Start a pinned playlist or select{' '}
              <strong className="font-display font-extrabold uppercase tracking-wider text-[#1C1917] dark:text-[#F5F1EA]">
                {settings.spotifyDeviceName}
              </strong>{' '}
              from any Spotify app on your Wi-Fi.
            </p>
          )}

          <dl className="space-y-3 pt-4 border-t border-[#EAE4D8] dark:border-[#2A2520] text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#6B6257] dark:text-[#A1978A]">Soloist WebSocket</dt>
              <dd className="font-mono text-[#1C1917] dark:text-[#F5F1EA]">
                {soloist.connected ? 'Connected' : soloist.wsUrl}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#6B6257] dark:text-[#A1978A]">Soloist Pairing</dt>
              <dd
                className={`font-medium text-right ${
                  soloist.connected && soloist.authenticated
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : soloist.connected
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-[#6B6257] dark:text-[#A1978A]'
                }`}
              >
                {soloist.connected && soloist.authenticated
                  ? soloist.isActive
                    ? 'Paired · Active'
                    : 'Paired & Ready'
                  : soloist.connected
                    ? `Select "${settings.spotifyDeviceName}" in Spotify app once`
                    : 'Daemon offline'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#6B6257] dark:text-[#A1978A]">Audio Routing</dt>
              <dd className="font-medium text-[#1C1917] dark:text-[#F5F1EA]">{outputLabel}</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#6B6257] dark:text-[#A1978A]">Spotify Account</dt>
              <dd className="font-medium text-[#1C1917] dark:text-[#F5F1EA]">
                {spotifyOAuth.connected
                  ? `Permanent · ${spotifyOAuth.displayName || 'Connected'}`
                  : 'Not connected'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#6B6257] dark:text-[#A1978A]">Radio Handover</dt>
              <dd className="font-medium text-[#1C1917] dark:text-[#F5F1EA]">
                {settings.autoTakeoverSpotify ? 'Auto-pause radio' : 'Manual switch'}
              </dd>
            </div>
          </dl>

          {state.driverMode === 'browser' && (
            <div className="pt-4 border-t border-[#EAE4D8] dark:border-[#2A2520] space-y-3">
              <p className="text-xs font-medium text-[#575047] dark:text-[#B5ACA0]">
                Preview Mode: Test Automatic Radio-to-Spotify Handover
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSimulateSpotify('connect')}
                  className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {isPlaying ? <Disc3 className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>Simulate Cast</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSimulateSpotify('pause')}
                  disabled={!isSpotifyActive}
                  className="px-3.5 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>Pause</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSimulateSpotify('disconnect')}
                  disabled={!isSpotifyActive}
                  className="px-3.5 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Stop</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
