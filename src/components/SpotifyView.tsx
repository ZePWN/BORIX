import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Disc3,
  Link2,
  ListMusic,
  LogOut,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Speaker,
  Square,
} from 'lucide-react';
import type {
  AudioSettings,
  PlaybackState,
  SoloistStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  SpotifyWebPlaylist,
} from '../shared/types';
import { borixApi } from '../lib/api';

const SPOTIFY_HERO_IMAGE = '/src/assets/images/spotify_hifi_receiver_1797887793626.jpg';

interface SpotifyViewProps {
  state: PlaybackState;
  settings: AudioSettings;
  soloist: SoloistStatus;
  spotifyOAuth: SpotifyOAuthStatus;
  spotifyPlaylists: SpotifyPlaylistPreset[];
  sessionToken: string | null;
  onSpotifyOAuthChanged: (next: SpotifyOAuthStatus) => void;
  onPlaybackUpdated: (next: PlaybackState) => void;
  onSimulateSpotify: (action: 'connect' | 'pause' | 'disconnect') => void;
  onReturnToRadio: () => void;
  onNotify: (message: string) => void;
}

export const SpotifyView: React.FC<SpotifyViewProps> = ({
  state,
  settings,
  soloist,
  spotifyOAuth,
  spotifyPlaylists,
  sessionToken,
  onSpotifyOAuthChanged,
  onPlaybackUpdated,
  onSimulateSpotify,
  onReturnToRadio,
  onNotify,
}) => {
  const [connecting, setConnecting] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [userPlaylists, setUserPlaylists] = useState<SpotifyWebPlaylist[]>([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [playlistSearch, setPlaylistSearch] = useState('');
  const [directUri, setDirectUri] = useState('');
  const [directBusy, setDirectBusy] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const isSpotifyActive = state.source === 'spotify';
  const isPlaying = isSpotifyActive && state.status === 'playing';
  const isPaused = isSpotifyActive && state.status === 'paused';

  const outputLabel =
    settings.outputMode === 'usb_dac'
      ? 'USB Audio DAC'
      : settings.outputMode === 'custom' && settings.customAlsaDevice
        ? settings.customAlsaDevice
        : 'Raspberry Pi 3.5mm Aux / Headphone Jack';

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadUserPlaylists = useCallback(async () => {
    setLoadingPlaylists(true);
    try {
      const res = await borixApi.getUserSpotifyPlaylists(sessionToken);
      setUserPlaylists(res.playlists);
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Unable to fetch Spotify playlists.');
    } finally {
      setLoadingPlaylists(false);
    }
  }, [sessionToken]);

  const refreshOAuthStatus = useCallback(async () => {
    try {
      const next = await borixApi.getSpotifyOAuthStatus(sessionToken);
      onSpotifyOAuthChanged(next);
      if (next.connected) {
        void loadUserPlaylists();
      } else {
        setUserPlaylists([]);
      }
    } catch {
      // Ignore transient status errors
    }
  }, [loadUserPlaylists, onSpotifyOAuthChanged, sessionToken]);

  useEffect(() => {
    if (spotifyOAuth.connected) {
      void loadUserPlaylists();
    } else {
      setUserPlaylists([]);
    }
  }, [spotifyOAuth.connected, loadUserPlaylists]);

  // Strict same-origin popup OAuth postMessage listener
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(null);
        void refreshOAuthStatus();
        onNotify('Spotify account connected. Your playlists are ready.');
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(event.data.error || 'Spotify authorization failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onNotify, refreshOAuthStatus, stopPolling]);

  const handleConnectSpotify = async () => {
    setOauthError(null);
    setConnecting(true);
    try {
      const { url } = await borixApi.getSpotifyOAuthUrl(sessionToken);
      const popup = window.open(url, 'borix_spotify_oauth', 'width=600,height=720');
      if (!popup) {
        setConnecting(false);
        setOauthError('Please allow popups for this site to connect your Spotify account.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        await refreshOAuthStatus();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setOauthError(err instanceof Error ? err.message : 'Unable to start Spotify sign-in.');
    }
  };

  const handleDisconnectSpotify = async () => {
    try {
      const res = await borixApi.logoutSpotifyOAuth(sessionToken);
      onSpotifyOAuthChanged(res.spotifyOAuth);
      setUserPlaylists([]);
      onNotify('Disconnected Spotify account.');
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Could not disconnect Spotify.');
    }
  };

  const handlePlayPlaylist = async (payload: { uri: string; name?: string; coverUrl?: string }) => {
    setPlayError(null);
    setDirectBusy(true);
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
      setDirectBusy(false);
    }
  };

  const handleDirectUriSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directUri.trim()) return;
    await handlePlayPlaylist({ uri: directUri.trim(), name: 'Spotify Playlist' });
    setDirectUri('');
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

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {spotifyOAuth.connected ? (
                  <button
                    type="button"
                    onClick={() => void handleDisconnectSpotify()}
                    className="px-4 py-2.5 rounded-lg border border-white/25 bg-black/40 hover:bg-black/60 text-[#F7F3EC] text-xs font-medium whitespace-nowrap flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Disconnect {spotifyOAuth.displayName || 'Spotify'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleConnectSpotify()}
                    disabled={connecting}
                    className="px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#141210] font-semibold text-xs whitespace-nowrap flex items-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <ListMusic className="w-4 h-4" />
                    <span>{connecting ? 'Connecting...' : 'Connect Spotify Account'}</span>
                  </button>
                )}

                {isSpotifyActive && (
                  <button
                    type="button"
                    onClick={onReturnToRadio}
                    className="px-4 py-2.5 rounded-lg border border-white/25 bg-black/40 hover:bg-black/60 text-[#F7F3EC] font-medium text-xs whitespace-nowrap flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Radio className="w-4 h-4" />
                    <span>Back to Radio</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {oauthError && (
        <div className="rounded-xl border border-red-600/35 bg-red-50 dark:bg-red-950/25 px-5 py-3.5 text-xs font-medium text-red-800 dark:text-red-300">
          {oauthError}
        </div>
      )}

      {playError && (
        <div className="rounded-xl border border-amber-600/40 bg-amber-50 dark:bg-amber-950/25 px-5 py-3.5 text-xs font-medium text-amber-950 dark:text-amber-200">
          {playError}
        </div>
      )}

      {/* Main 2-Column Spotify Playlists & Soloist Deck */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Spotify Playlists (Your Account + Curated House Playlists + Direct Link) */}
        <div className="lg:col-span-7 space-y-6">
          {/* Play Any Playlist Link Directly via Soloist */}
          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <Link2 className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <div>
                <h2 className="font-display text-base font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Play a Spotify Playlist on Pi Aux
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                  Paste any Spotify playlist link or URI to launch directly on Spotify Soloist
                </p>
              </div>
            </div>

            <form onSubmit={handleDirectUriSubmit} className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={directUri}
                onChange={(e) => setDirectUri(e.target.value)}
                placeholder="https://open.spotify.com/playlist/... or spotify:playlist:..."
                aria-label="Spotify playlist URL or URI"
                className="flex-1 h-10 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] placeholder:text-[#887F73] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
              />
              <button
                type="submit"
                disabled={directBusy || !directUri.trim()}
                className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Play on BORIX</span>
              </button>
            </form>
          </section>

          {/* House Curated Playlist Presets (configured in Back-Office) */}
          {spotifyPlaylists.length > 0 && (
            <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4">
              <div className="pb-3 border-b border-[#EAE4D8] dark:border-[#2A2520]">
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Pinned House Playlists ({spotifyPlaylists.length})
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  One-tap Spotify playlists routed to your Raspberry Pi aux output via Soloist
                </p>
              </div>

              <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
                {spotifyPlaylists.map((preset) => (
                  <div
                    key={preset.id}
                    className="py-3.5 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-[#1C1917] dark:text-[#F5F1EA] truncate">
                        {preset.name}
                      </p>
                      <p className="text-xs text-[#6B6257] dark:text-[#A1978A] truncate mt-0.5">
                        {preset.description || preset.uri}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={directBusy}
                      onClick={() =>
                        void handlePlayPlaylist({
                          uri: preset.uri,
                          name: preset.name,
                          coverUrl: preset.coverUrl,
                        })
                      }
                      className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                      <span>Play</span>
                    </button>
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
                    ? `Signed in as ${spotifyOAuth.displayName || 'Spotify listener'} · Click any playlist to play`
                    : 'Connect your Spotify account to browse and play your personal playlists'}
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
                  {spotifyOAuth.configured
                    ? 'Sign in with Spotify to load your playlists and launch them directly through your Raspberry Pi aux output.'
                    : 'Configure SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Settings > Secrets (or your Raspberry Pi .env) to browse your Spotify library here.'}
                </p>
                {spotifyOAuth.configured && (
                  <button
                    type="button"
                    onClick={() => void handleConnectSpotify()}
                    disabled={connecting}
                    className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold cursor-pointer"
                  >
                    {connecting ? 'Connecting...' : 'Connect Spotify'}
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
              <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E] max-h-[420px] overflow-y-auto pr-1">
                {filteredUserPlaylists.map((playlist) => (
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
                        <p className="text-xs text-[#6B6257] dark:text-[#A1978A] truncate">
                          {playlist.ownerName} · {playlist.trackCount} tracks
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={directBusy}
                      onClick={() =>
                        void handlePlayPlaylist({
                          uri: playlist.uri,
                          name: playlist.name,
                          coverUrl: playlist.coverUrl,
                        })
                      }
                      className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                      <span>Play</span>
                    </button>
                  </div>
                ))}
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
              . Start playlists above or select{' '}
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
              <dt className="text-[#6B6257] dark:text-[#A1978A]">Audio Routing</dt>
              <dd className="font-medium text-[#1C1917] dark:text-[#F5F1EA]">{outputLabel}</dd>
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
