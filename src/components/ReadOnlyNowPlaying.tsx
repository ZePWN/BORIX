import React, { useMemo, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { AudioSettings, PlaybackState, Station } from '../shared/types';
import { VfdSpectrum } from './VfdSpectrum';
import { VfdProgressBar } from './VfdProgressBar';

const FALLBACK_ARTWORK = '/src/assets/images/analog_radio_artwork_1797887791771.jpg';
const VOLUME_SEGMENTS = 20;

interface ReadOnlyNowPlayingProps {
  state: PlaybackState;
  stations: Station[];
  settings: AudioSettings;
}

export const ReadOnlyNowPlaying: React.FC<ReadOnlyNowPlayingProps> = ({
  state,
  stations,
  settings,
}) => {
  const [artworkFailed, setArtworkFailed] = useState<string | null>(null);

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

  return (
    <div className="space-y-6">
      {/* Live Read-Only Alpine Head Unit */}
      <section
        aria-label="Live Now Playing"
        className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 space-y-5"
      >
        {/* Unified Black-Glass Radio Faceplate (merged at lg+, split stacked panes below lg) */}
        <div className="flex flex-col gap-3 lg:gap-0 lg:rounded-xl lg:border lg:border-[#2D2722] lg:bg-[#0B0A09] lg:shadow-[inset_0_2px_14px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.04)] lg:overflow-hidden">
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 lg:gap-0 items-stretch">
            {/* Left Pane: Album Art & Now Playing Info */}
            <div className="rounded-lg border border-[#2D2722] bg-[#0B0A09] p-4 sm:p-5 shadow-[inset_0_2px_12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.04)] lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:px-6 lg:py-5 flex flex-col sm:flex-row gap-5 items-start">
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

              <div className="min-w-0 flex-1 flex flex-col justify-between h-full space-y-3">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#9E9589]">
                    <span className="font-mono font-semibold text-[#F4D57D] [text-shadow:0_0_8px_rgba(244,213,125,0.28)]">
                      {isSpotify
                        ? 'Spotify Connect'
                        : activeStation
                          ? activeStation.name
                          : 'BORIX Receiver'}
                    </span>
                    <span aria-hidden="true" className="text-white/25">·</span>
                    <span>Live Now Playing</span>
                  </div>

                  <h1
                    style={{ textWrap: 'balance' }}
                    className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#F5F1EA] leading-tight"
                  >
                    {primaryTitle}
                  </h1>

                  <p className="text-sm text-[#B5ACA0] leading-relaxed">
                    {primarySubtitle}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#9E9589] font-mono tabular-nums">
                  <span>
                    {state.status === 'playing'
                      ? 'Playing'
                      : state.status === 'paused'
                        ? 'Paused'
                        : 'Stopped'}
                  </span>
                  {state.track?.bitrateLabel && (
                    <>
                      <span aria-hidden="true" className="text-white/25">·</span>
                      <span>{state.track.bitrateLabel}</span>
                    </>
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

      </section>
    </div>
  );
};
