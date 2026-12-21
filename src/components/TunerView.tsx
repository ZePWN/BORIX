import React, { useMemo, useState } from 'react';
import {
  Disc3,
  ExternalLink,
  Pause,
  Play,
  Radio,
  Search,
  SkipBack,
  SkipForward,
  Smartphone,
  Square,
  Star,
} from 'lucide-react';
import type { AudioSettings, PlaybackState, Station, StreamQuality } from '../shared/types';
import { VfdSpectrum } from './VfdSpectrum';
import { RotaryVolumeKnob } from './RotaryVolumeKnob';

const FALLBACK_ARTWORK = '/src/assets/images/analog_radio_artwork_1797887791771.jpg';

interface TunerViewProps {
  stations: Station[];
  state: PlaybackState;
  settings: AudioSettings;
  browserAudioNeedsGesture: boolean;
  onUnlockBrowserAudio: () => void;
  onSelectStation: (stationId: string) => void;
  onControl: (action: 'pause' | 'resume' | 'stop' | 'next' | 'prev') => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onQualityChange: (quality: StreamQuality) => void;
  canAccessBackOffice: boolean;
  onOpenBackOffice: () => void;
  lockScreenEnabled: boolean;
  lockScreenSupported: boolean;
  onToggleLockScreen: () => void;
}

export const TunerView: React.FC<TunerViewProps> = ({
  stations,
  state,
  settings,
  browserAudioNeedsGesture,
  onUnlockBrowserAudio,
  onSelectStation,
  onControl,
  onVolumeChange,
  onToggleMute,
  onQualityChange,
  canAccessBackOffice,
  onOpenBackOffice,
  lockScreenEnabled,
  lockScreenSupported,
  onToggleLockScreen,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'favorites'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [artworkFailed, setArtworkFailed] = useState<string | null>(null);

  const activeStation = useMemo(
    () => stations.find((s) => s.id === state.stationId) ?? null,
    [stations, state.stationId]
  );

  const filteredStations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return stations.filter((station) => {
      if (filterMode === 'favorites' && !station.favorite) return false;
      if (!q) return true;
      return (
        station.name.toLowerCase().includes(q) ||
        station.genre.toLowerCase().includes(q) ||
        station.description.toLowerCase().includes(q)
      );
    });
  }, [stations, filterMode, searchQuery]);

  const isPlaying = state.status === 'playing';
  const isSpotify = state.source === 'spotify';
  const supportsFlac = Boolean(activeStation?.flacStreamUrl) && !isSpotify;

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
      : activeStation?.description || 'Choose a station below to begin streaming.';

  const trackSeed = `${state.source}:${state.stationId ?? ''}:${state.track?.title ?? ''}:${state.track?.artist ?? ''}`;

  const handlePrimaryPlayToggle = () => {
    if (isPlaying) {
      onControl('pause');
    } else if (state.source === 'idle' && stations.length > 0) {
      onSelectStation(stations[0].id);
    } else {
      onControl('resume');
    }
  };

  return (
    <div className="space-y-6">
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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left 6 Columns: Album Art & Now Playing Info */}
          <div className="lg:col-span-6 flex flex-col sm:flex-row gap-5 items-start">
            {/* Square Album / Station Artwork */}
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

            {/* Now Playing Metadata */}
            <div className="min-w-0 flex-1 flex flex-col justify-between h-full space-y-2.5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B6257] dark:text-[#A89F92]">
                  <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                    {isSpotify
                      ? 'Spotify Connect'
                      : activeStation
                        ? activeStation.name
                        : 'BORIX Receiver'}
                  </span>
                  {state.track?.bitrateLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{state.track.bitrateLabel}</span>
                    </>
                  )}
                </div>

                <h1
                  style={{ textWrap: 'balance' }}
                  className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917] dark:text-[#F5F1EA] leading-tight"
                >
                  {primaryTitle}
                </h1>

                <p className="text-sm text-[#575047] dark:text-[#B5ACA0] leading-relaxed line-clamp-3">
                  {primarySubtitle}
                </p>
              </div>

              <div className="pt-1 space-y-1">
                {activeStation?.homepageUrl && !isSpotify && (
                  <a
                    href={activeStation.homepageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline"
                  >
                    <span>Visit station website</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                {state.lastError && (
                  <p className="text-xs font-medium text-red-700 dark:text-red-400">
                    {state.lastError}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Right 6 Columns: Classic Alpine Multi-Color VFD Spectrum Analyzer */}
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

        {/* Bottom Head-Unit Transport & Quality Bar */}
        <div className="pt-5 border-t border-[#EAE4D8] dark:border-[#2A2520] flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onControl('prev')}
              disabled={stations.length < 2 || isSpotify}
              aria-label="Previous station"
              className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handlePrimaryPlayToggle}
              disabled={stations.length === 0 && !isSpotify}
              className="h-11 px-6 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] font-semibold text-sm flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-40 transition-colors cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={() => onControl('stop')}
              disabled={state.status === 'stopped'}
              aria-label="Stop playback"
              className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
            >
              <Square className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => onControl('next')}
              disabled={stations.length < 2 || isSpotify}
              aria-label="Next station"
              className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
            </button>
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
                  onClick={() => onQualityChange('aac')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    state.quality === 'aac'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  AAC 320k
                </button>
                <button
                  type="button"
                  onClick={() => onQualityChange('flac')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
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

      {/* LOWER DECK: Radio Stations (Left 7 Cols) + Master Volume (Right 5 Cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left 7 Columns: Radio Stations */}
        <section
          aria-label="Radio Stations"
          className="lg:col-span-7 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 flex flex-col"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <div>
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Stations
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Click any station to tune immediately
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
                  placeholder="Filter stations..."
                  aria-label="Filter stations"
                  className="h-9 pl-9 pr-3 w-44 sm:w-48 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] placeholder:text-[#887F73] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              {/* Segmented All / Favorites filter */}
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#F1ECE2] dark:bg-[#141210] border border-[#E3DDD2] dark:border-[#2C2722]">
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    filterMode === 'all'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  All ({stations.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('favorites')}
                  className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    filterMode === 'favorites'
                      ? 'bg-white dark:bg-[#26221D] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                      : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
                  }`}
                >
                  Favorites
                </button>
              </div>
            </div>
          </div>

          {filteredStations.length === 0 ? (
            <div className="flex-1 py-12 flex flex-col items-center justify-center text-center space-y-3">
              <Radio className="w-7 h-7 text-[#8A8074] dark:text-[#786F64]" />
              <p className="text-sm text-[#5E564C] dark:text-[#A99F91]">
                {stations.length === 0
                  ? 'No radio stations configured yet.'
                  : 'No stations match your current filter.'}
              </p>
              {stations.length === 0 && canAccessBackOffice && (
                <button
                  type="button"
                  onClick={onOpenBackOffice}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Add Stations in Back-Office
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E] flex-1">
              {filteredStations.map((station, index) => {
                const isSelected = state.source === 'radio' && state.stationId === station.id;
                const isStationPlaying = isSelected && state.status === 'playing';
                return (
                  <button
                    key={station.id}
                    type="button"
                    onClick={() => onSelectStation(station.id)}
                    className={`w-full text-left py-4 px-3 -mx-3 rounded-lg flex items-center justify-between gap-4 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#F8F3E8] dark:bg-[#241F19]'
                        : 'hover:bg-[#F7F4EE] dark:hover:bg-[#211D19]'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <span
                        className={`w-7 shrink-0 font-mono tabular-nums text-xs font-semibold ${
                          isSelected
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-[#847A6E] dark:text-[#7B7267]'
                        }`}
                      >
                        {String(index + 1).padStart(2, '0')}
                      </span>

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
                              <span>Live Track Info</span>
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
              })}
            </div>
          )}
        </section>

        {/* Right 5 Columns: Master Volume */}
        <section
          aria-label="Master Volume and Audio Output"
          className="lg:col-span-5 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <div>
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Master Volume
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Drag dial, scroll wheel, or use fine steps
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-[#6B6257] dark:text-[#A1978A]">
              {state.driverMode === 'alsa' ? 'Pi ALSA' : 'Preview Audio'}
            </span>
          </div>

          <div className="py-6 flex items-center justify-center">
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
                {outputLabel}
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
        </section>
      </div>
    </div>
  );
};
