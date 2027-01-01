import React, { useMemo, useState } from 'react';
import { Globe, Volume2, VolumeX } from 'lucide-react';
import type { AudioSettings, KioskConfig, PlaybackState, Station } from '../shared/types';
import { VfdSpectrum } from './VfdSpectrum';
import { VfdProgressBar } from './VfdProgressBar';

const FALLBACK_ARTWORK = '/src/assets/images/analog_radio_artwork_1797887791771.jpg';
const VOLUME_SEGMENTS = 20;

interface KioskViewProps {
  state: PlaybackState;
  stations: Station[];
  settings: AudioSettings;
  config: KioskConfig;
}

function formatPlainStationUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export const KioskView: React.FC<KioskViewProps> = ({
  state,
  stations,
  settings,
  config,
}) => {
  const [artworkFailed, setArtworkFailed] = useState<string | null>(null);
  const [nextArtworkFailed, setNextArtworkFailed] = useState<string | null>(null);

  const activeStation = useMemo(
    () => stations.find((s) => s.id === state.stationId) ?? null,
    [stations, state.stationId]
  );

  const isSpotify = state.source === 'spotify';
  const isPlaying = state.status === 'playing';
  const isRadioParadise = Boolean(
    activeStation && activeStation.rpChannel !== null && activeStation.rpChannel !== undefined
  );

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

  const sourceLabel = isSpotify
    ? state.spotify.contextName || 'Spotify Connect'
    : activeStation
      ? activeStation.name
      : 'BORIX Receiver';

  const statusLabel =
    state.status === 'playing'
      ? 'Playing'
      : state.status === 'paused'
        ? 'Paused'
        : state.status === 'buffering'
          ? 'Buffering'
          : 'Idle';

  const stationUrlText =
    config.showStationUrl && !isSpotify
      ? formatPlainStationUrl(activeStation?.homepageUrl)
      : null;

  const trackSeed = `${state.source}:${state.stationId ?? ''}:${state.track?.title ?? ''}:${state.track?.artist ?? ''}`;
  const clampedVolume = Math.max(0, Math.min(100, Math.round(state.volume)));
  const activeSegments = state.muted ? 0 : Math.round((clampedVolume / 100) * VOLUME_SEGMENTS);

  const nextTrack = useMemo(() => {
    if (!config.showNextTrack) return null;
    if (state.source === 'idle' || state.status === 'stopped') return null;
    const candidate = state.queue[0];
    if (!candidate || !candidate.title?.trim() || !candidate.artist?.trim()) {
      return null;
    }
    return candidate;
  }, [config.showNextTrack, state.source, state.status, state.queue]);

  const nextCoverUrl =
    nextTrack?.coverUrl && nextArtworkFailed !== nextTrack.coverUrl
      ? nextTrack.coverUrl
      : FALLBACK_ARTWORK;

  const handleArtError = () => {
    if (state.track?.coverUrl && artworkFailed !== state.track.coverUrl) {
      setArtworkFailed(state.track.coverUrl);
    }
  };

  const handleNextArtError = () => {
    if (nextTrack?.coverUrl && nextArtworkFailed !== nextTrack.coverUrl) {
      setNextArtworkFailed(nextTrack.coverUrl);
    }
  };

  const renderStationUrl = (tone: 'dark' | 'adaptive' = 'adaptive') => {
    if (!stationUrlText) return null;
    return (
      <div
        className={`inline-flex items-center gap-1.5 font-mono text-xs tracking-wide select-text ${
          tone === 'dark'
            ? 'text-[#F4D57D]/85'
            : 'text-[#6B6257] dark:text-[#C4B9A9]'
        }`}
      >
        <Globe
          className={`w-3.5 h-3.5 shrink-0 ${
            tone === 'dark'
              ? 'text-[#F4D57D]/70'
              : 'text-amber-700/80 dark:text-[#F4D57D]/75'
          }`}
          aria-hidden="true"
        />
        <span>{stationUrlText}</span>
      </div>
    );
  };

  const renderNextTrackStrip = (variant: 'faceplate' | 'kenburns' | 'adaptive') => {
    if (!nextTrack) return null;

    if (variant === 'faceplate') {
      return (
        <div
          aria-label="Up Next"
          className="rounded-lg border border-[#2D2722] bg-[#0B0A09] px-4 py-3 shadow-[inset_0_2px_10px_rgba(0,0,0,0.8)] lg:rounded-none lg:border-0 lg:border-t lg:border-white/10 lg:bg-transparent lg:shadow-none lg:px-6 lg:py-3 flex items-center gap-3.5 transition-opacity duration-200"
        >
          <div className="w-10 h-10 shrink-0 rounded-md overflow-hidden border border-white/12 bg-[#141210]">
            <img
              src={nextCoverUrl}
              alt={`${nextTrack.title} by ${nextTrack.artist}`}
              referrerPolicy="no-referrer"
              onError={handleNextArtError}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
            <span className="text-xs font-mono font-medium text-[#F4D57D]/85 whitespace-nowrap shrink-0">
              Up Next
            </span>
            <div className="min-w-0 flex items-baseline gap-2 truncate">
              <span className="text-sm font-semibold text-[#F5F1EA] truncate">
                {nextTrack.title}
              </span>
              <span aria-hidden="true" className="text-white/25 shrink-0">
                ·
              </span>
              <span className="text-xs text-[#B5ACA0] truncate">
                {nextTrack.artist}
              </span>
            </div>
          </div>
        </div>
      );
    }

    if (variant === 'kenburns') {
      return (
        <div
          aria-label="Up Next"
          className="rounded-xl border border-white/12 bg-[#0B0A09]/70 backdrop-blur-md px-4 py-3 shadow-[0_8px_28px_rgba(0,0,0,0.45)] flex items-center gap-3.5 transition-opacity duration-200"
        >
          <div className="w-10 h-10 shrink-0 rounded-md overflow-hidden border border-white/15 bg-[#141210]">
            <img
              src={nextCoverUrl}
              alt={`${nextTrack.title} by ${nextTrack.artist}`}
              referrerPolicy="no-referrer"
              onError={handleNextArtError}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5">
            <span className="text-xs font-mono font-medium text-[#F4D57D] whitespace-nowrap shrink-0">
              Up Next
            </span>
            <div className="min-w-0 flex items-baseline gap-2 truncate">
              <span className="text-sm font-semibold text-[#F5F1EA] truncate">
                {nextTrack.title}
              </span>
              <span aria-hidden="true" className="text-white/30 shrink-0">
                ·
              </span>
              <span className="text-xs text-[#DCD2C4]/90 truncate">
                {nextTrack.artist}
              </span>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        aria-label="Up Next"
        className="w-full max-w-xl mx-auto lg:mx-0 pt-3.5 border-t border-[#DFD8CA] dark:border-[#2E2924] flex items-center gap-3.5 text-left transition-opacity duration-200"
      >
        <div className="w-10 h-10 shrink-0 rounded-md overflow-hidden border border-[#DFD8CA] dark:border-[#2E2924] bg-[#EAE4D8] dark:bg-[#0B0A09]">
          <img
            src={nextCoverUrl}
            alt={`${nextTrack.title} by ${nextTrack.artist}`}
            referrerPolicy="no-referrer"
            onError={handleNextArtError}
            className="w-full h-full object-cover"
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-mono font-medium text-amber-700 dark:text-[#F4D57D]">
            Up Next
          </div>
          <div className="min-w-0 flex items-baseline gap-2 truncate mt-0.5">
            <span className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
              {nextTrack.title}
            </span>
            <span aria-hidden="true" className="text-[#9A9082] dark:text-white/25 shrink-0">
              ·
            </span>
            <span className="text-xs text-[#575047] dark:text-[#B5ACA0] truncate">
              {nextTrack.artist}
            </span>
          </div>
        </div>
      </div>
    );
  };

  const renderMinimalTopBar = (overImage: boolean) => {
    if (!config.showTopBar) return null;
    return (
      <header
        className={`relative z-20 shrink-0 h-14 px-5 sm:px-8 flex items-center justify-between gap-4 border-b ${
          overImage
            ? 'border-white/10 bg-black/30 backdrop-blur-md text-[#F5F1EA]'
            : 'border-[#E3DDD2] dark:border-[#2A2520] bg-[#F6F4EF]/90 dark:bg-[#141210]/90 backdrop-blur-sm text-[#1C1917] dark:text-[#F5F1EA]'
        }`}
      >
        <span className="font-display text-lg sm:text-xl font-extrabold tracking-[0.16em] uppercase whitespace-nowrap shrink-0">
          BORIX
        </span>
        <div
          className={`flex items-center gap-2.5 text-xs font-mono tabular-nums truncate ${
            overImage ? 'text-[#E6DED2]/85' : 'text-[#6B6257] dark:text-[#A1978A]'
          }`}
        >
          <span className="truncate">{sourceLabel}</span>
          <span aria-hidden="true" className={overImage ? 'text-white/30' : 'text-[#B8AFA3] dark:text-white/25'}>
            ·
          </span>
          <span className={isPlaying ? (overImage ? 'text-[#F4D57D]' : 'text-amber-700 dark:text-[#F4D57D]') : ''}>
            {statusLabel}
          </span>
        </div>
      </header>
    );
  };

  // STYLE 2: Full-Bleed Album Art with Ken Burns Motion
  if (config.style === 'kenburns') {
    return (
      <div className="relative min-h-[100dvh] w-full flex flex-col overflow-hidden bg-[#0B0A09] text-[#F5F1EA]">
        {/* Full-bleed animated artwork backdrop */}
        <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
          <img
            key={liveCoverUrl}
            src={liveCoverUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={handleArtError}
            className={`w-full h-full object-cover object-center ${
              isPlaying ? 'borix-kenburns' : 'scale-105'
            }`}
          />
          {/* Rich smoked vignette scrim for crisp WCAG contrast over bright artwork */}
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_25%,rgba(11,10,9,0.28),rgba(11,10,9,0.78)_68%,rgba(11,10,9,0.92)_100%)]" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0A09]/95 via-[#0B0A09]/45 to-[#0B0A09]/35" />
        </div>

        {renderMinimalTopBar(true)}

        <main className="relative z-10 flex-1 flex flex-col justify-end p-6 sm:p-10 lg:p-14 gap-6 max-w-7xl w-full mx-auto">
          <div
            className={`grid grid-cols-1 gap-8 items-end ${
              config.showEq ? 'lg:grid-cols-[minmax(0,1fr)_minmax(340px,460px)]' : ''
            }`}
          >
            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm font-mono tabular-nums text-[#E5DCD0]/85">
                <span className="font-semibold text-[#F4D57D] [text-shadow:0_0_12px_rgba(244,213,125,0.4)]">
                  {sourceLabel}
                </span>
                {state.track?.bitrateLabel && (
                  <>
                    <span aria-hidden="true" className="text-white/30">·</span>
                    <span>{state.track.bitrateLabel}</span>
                  </>
                )}
                {!config.showTopBar && (
                  <>
                    <span aria-hidden="true" className="text-white/30">·</span>
                    <span>{statusLabel}</span>
                  </>
                )}
              </div>

              <h1
                style={{ textWrap: 'balance' }}
                className="font-display text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#F5F1EA] leading-[1.06] [text-shadow:0_4px_24px_rgba(0,0,0,0.65)]"
              >
                {primaryTitle}
              </h1>

              <p className="text-base sm:text-lg lg:text-xl text-[#DCD2C4] leading-relaxed max-w-3xl [text-shadow:0_2px_12px_rgba(0,0,0,0.7)]">
                {primarySubtitle}
              </p>

              {stationUrlText && <div className="pt-1">{renderStationUrl('dark')}</div>}
            </div>

            {config.showEq && (
              <div className="w-full">
                <div className="rounded-xl border border-white/12 bg-[#0B0A09]/80 backdrop-blur-md shadow-[0_12px_40px_rgba(0,0,0,0.55)] overflow-hidden">
                  <VfdSpectrum
                    status={state.status}
                    source={state.source}
                    volume={state.volume}
                    muted={state.muted}
                    trackSeed={trackSeed}
                    liveSpectrumEnabled={settings.liveSpectrumEnabled}
                    embedded={false}
                  />
                </div>
              </div>
            )}
          </div>

          <VfdProgressBar
            progress={state.trackProgress}
            status={state.status}
            source={state.source}
            serverUpdatedAt={state.updatedAt}
            isRadioParadise={isRadioParadise}
          />

          {renderNextTrackStrip('kenburns')}
        </main>
      </div>
    );
  }

  // STYLE 3: Large Album Art Showcase
  if (config.style === 'large_art') {
    return (
      <div className="min-h-[100dvh] flex flex-col bg-[#F6F4EF] text-[#1C1917] dark:bg-[#141210] dark:text-[#F5F1EA] transition-colors duration-200">
        {renderMinimalTopBar(false)}

        <main className="flex-1 flex flex-col justify-center p-6 sm:p-10 lg:p-12 max-w-7xl w-full mx-auto gap-8">
          <div className="grid grid-cols-1 lg:grid-cols-[auto_minmax(0,1fr)] gap-8 lg:gap-12 items-center">
            <div className="mx-auto lg:mx-0 w-64 h-64 sm:w-80 sm:h-80 lg:w-[24rem] lg:h-[24rem] shrink-0 rounded-2xl overflow-hidden border border-[#DFD8CA] dark:border-[#2E2924] bg-[#EAE4D8] dark:bg-[#0B0A09] shadow-[0_24px_60px_rgba(0,0,0,0.28)] dark:shadow-[0_24px_64px_rgba(0,0,0,0.68)]">
              <img
                src={liveCoverUrl}
                alt={primaryTitle}
                referrerPolicy="no-referrer"
                onError={handleArtError}
                className="w-full h-full object-cover"
              />
            </div>

            <div className="min-w-0 flex flex-col justify-center space-y-5 text-center lg:text-left">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-center lg:justify-start gap-2.5 text-xs sm:text-sm font-mono tabular-nums text-[#6B6257] dark:text-[#A89F92]">
                  <span className="font-semibold text-amber-700 dark:text-[#F4D57D]">
                    {sourceLabel}
                  </span>
                  {state.track?.bitrateLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{state.track.bitrateLabel}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{statusLabel}</span>
                </div>

                <h1
                  style={{ textWrap: 'balance' }}
                  className="font-display text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-[#1C1917] dark:text-[#F5F1EA] leading-[1.08]"
                >
                  {primaryTitle}
                </h1>

                <p className="text-base sm:text-lg text-[#575047] dark:text-[#B5ACA0] leading-relaxed">
                  {primarySubtitle}
                </p>

                {stationUrlText && (
                  <div className="pt-1 flex justify-center lg:justify-start">
                    {renderStationUrl('adaptive')}
                  </div>
                )}
              </div>

              {config.showEq && (
                <div className="w-full max-w-xl mx-auto lg:mx-0">
                  <VfdSpectrum
                    status={state.status}
                    source={state.source}
                    volume={state.volume}
                    muted={state.muted}
                    trackSeed={trackSeed}
                    liveSpectrumEnabled={settings.liveSpectrumEnabled}
                  />
                </div>
              )}

              <div className="w-full max-w-xl mx-auto lg:mx-0">
                <VfdProgressBar
                  progress={state.trackProgress}
                  status={state.status}
                  source={state.source}
                  serverUpdatedAt={state.updatedAt}
                  isRadioParadise={isRadioParadise}
                />
              </div>

              {renderNextTrackStrip('adaptive')}
            </div>
          </div>
        </main>
      </div>
    );
  }

  // STYLE 4: Spinning Vinyl Sleeve Display
  if (config.style === 'vinyl') {
    return (
      <div className="min-h-[100dvh] flex flex-col bg-[#F6F4EF] text-[#1C1917] dark:bg-[#141210] dark:text-[#F5F1EA] transition-colors duration-200 overflow-x-hidden">
        {renderMinimalTopBar(false)}

        <main className="flex-1 flex flex-col justify-center p-6 sm:p-10 lg:p-12 max-w-7xl w-full mx-auto gap-8">
          <div className="grid grid-cols-1 lg:grid-cols-[auto_minmax(0,1fr)] gap-10 lg:gap-14 items-center">
            {/* Vinyl Sleeve + Peeking Spinning Record */}
            <div className="relative mx-auto lg:mx-0 w-[19rem] sm:w-[27rem] lg:w-[32rem] h-[14.5rem] sm:h-[20rem] lg:h-[23rem] flex items-center shrink-0 select-none">
              {/* Spinning Vinyl Disc peeking out to the right */}
              <div
                aria-hidden="true"
                className={`absolute right-0 top-1/2 -translate-y-1/2 w-[13.5rem] h-[13.5rem] sm:w-[19rem] sm:h-[19rem] lg:w-[22rem] lg:h-[22rem] rounded-full shadow-[0_18px_42px_rgba(0,0,0,0.48)] ${
                  isPlaying ? 'borix-vinyl-spin' : 'borix-vinyl-spin borix-vinyl-paused'
                }`}
              >
                <div className="w-full h-full rounded-full borix-vinyl-disc border border-white/10 flex items-center justify-center">
                  {/* Miniature center record label using live artwork */}
                  <div className="relative w-[36%] h-[36%] rounded-full overflow-hidden border-2 border-[#2D2722] shadow-inner bg-[#1C1916]">
                    <img
                      src={liveCoverUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      onError={handleArtError}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute inset-0 m-auto w-3 h-3 rounded-full bg-[#0B0A09] border border-white/25" />
                  </div>
                </div>
              </div>

              {/* Front Square Record Sleeve */}
              <div className="relative z-10 w-[14.5rem] h-[14.5rem] sm:w-[20rem] sm:h-[20rem] lg:w-[23rem] lg:h-[23rem] rounded-xl overflow-hidden border border-[#DFD8CA] dark:border-[#322C26] bg-[#EAE4D8] dark:bg-[#0B0A09] shadow-[10px_14px_38px_rgba(0,0,0,0.38)] dark:shadow-[10px_14px_44px_rgba(0,0,0,0.72)]">
                <img
                  src={liveCoverUrl}
                  alt={primaryTitle}
                  referrerPolicy="no-referrer"
                  onError={handleArtError}
                  className="w-full h-full object-cover"
                />
                {/* Subtle vinyl spine crease sheen */}
                <div
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 w-4 bg-gradient-to-r from-black/30 via-white/10 to-transparent"
                />
              </div>
            </div>

            <div className="min-w-0 flex flex-col justify-center space-y-5 text-center lg:text-left">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-center lg:justify-start gap-2.5 text-xs sm:text-sm font-mono tabular-nums text-[#6B6257] dark:text-[#A89F92]">
                  <span className="font-semibold text-amber-700 dark:text-[#F4D57D]">
                    {sourceLabel}
                  </span>
                  {state.track?.bitrateLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{state.track.bitrateLabel}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{statusLabel}</span>
                </div>

                <h1
                  style={{ textWrap: 'balance' }}
                  className="font-display text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-[#1C1917] dark:text-[#F5F1EA] leading-[1.08]"
                >
                  {primaryTitle}
                </h1>

                <p className="text-base sm:text-lg text-[#575047] dark:text-[#B5ACA0] leading-relaxed">
                  {primarySubtitle}
                </p>

                {stationUrlText && (
                  <div className="pt-1 flex justify-center lg:justify-start">
                    {renderStationUrl('adaptive')}
                  </div>
                )}
              </div>

              {config.showEq && (
                <div className="w-full max-w-xl mx-auto lg:mx-0">
                  <VfdSpectrum
                    status={state.status}
                    source={state.source}
                    volume={state.volume}
                    muted={state.muted}
                    trackSeed={trackSeed}
                    liveSpectrumEnabled={settings.liveSpectrumEnabled}
                  />
                </div>
              )}

              <div className="w-full max-w-xl mx-auto lg:mx-0">
                <VfdProgressBar
                  progress={state.trackProgress}
                  status={state.status}
                  source={state.source}
                  serverUpdatedAt={state.updatedAt}
                  isRadioParadise={isRadioParadise}
                />
              </div>

              {renderNextTrackStrip('adaptive')}
            </div>
          </div>
        </main>
      </div>
    );
  }

  // STYLE 1 (Default): Black-Glass Faceplate (matches main BORIX player)
  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#F6F4EF] text-[#1C1917] dark:bg-[#141210] dark:text-[#F5F1EA] transition-colors duration-200">
      {renderMinimalTopBar(false)}

      <main className="flex-1 flex flex-col justify-center max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-10">
        <section
          aria-label="Kiosk Now Playing"
          className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 space-y-5"
        >
          {/* Unified Black-Glass Radio Faceplate */}
          <div className="flex flex-col gap-3 lg:gap-0 lg:rounded-xl lg:border lg:border-[#2D2722] lg:bg-[#0B0A09] lg:shadow-[inset_0_2px_14px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.04)] lg:overflow-hidden">
            <div
              className={`grid grid-cols-1 gap-3 lg:gap-0 items-stretch ${
                config.showEq ? 'lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : ''
              }`}
            >
              {/* Album Art & Track Metadata */}
              <div className="rounded-lg border border-[#2D2722] bg-[#0B0A09] p-4 sm:p-5 shadow-[inset_0_2px_12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.04)] lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:px-6 lg:py-5 flex flex-col sm:flex-row gap-5 items-start">
                <div className="relative w-36 h-36 sm:w-44 sm:h-44 shrink-0 rounded-lg overflow-hidden border border-[#2A2520] bg-[#141210] shadow-[0_8px_20px_rgba(0,0,0,0.55)]">
                  <img
                    src={liveCoverUrl}
                    alt={primaryTitle}
                    referrerPolicy="no-referrer"
                    onError={handleArtError}
                    className="w-full h-full object-cover"
                  />
                </div>

                <div className="min-w-0 flex-1 flex flex-col justify-between h-full space-y-3">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#9E9589]">
                      <span className="font-mono font-semibold text-[#F4D57D] [text-shadow:0_0_8px_rgba(244,213,125,0.28)]">
                        {sourceLabel}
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
                    <span>{statusLabel}</span>
                    {state.track?.bitrateLabel && (
                      <>
                        <span aria-hidden="true" className="text-white/25">·</span>
                        <span>{state.track.bitrateLabel}</span>
                      </>
                    )}
                    {stationUrlText && (
                      <>
                        <span aria-hidden="true" className="text-white/25">·</span>
                        <span className="text-[#F4D57D]/85 select-text">{stationUrlText}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {config.showEq && (
                <>
                  {/* Retro Brushed Vertical Hairline Divider with Subtle Center Calibration Ticks */}
                  <div
                    aria-hidden="true"
                    className="hidden lg:flex relative flex-col items-center justify-center self-stretch w-px my-4 bg-[linear-gradient(to_bottom,transparent,rgba(255,255,255,0.12)_18%,rgba(244,213,125,0.32)_50%,rgba(255,255,255,0.12)_82%,transparent)]"
                  >
                    <span className="absolute top-1/2 -translate-y-2.5 h-px w-2 bg-white/25" />
                    <span className="absolute top-1/2 -translate-y-1/2 h-px w-3.5 bg-[#F4D57D]/60" />
                    <span className="absolute top-1/2 translate-y-2.5 h-px w-2 bg-white/25" />
                  </div>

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
                </>
              )}
            </div>

            <VfdProgressBar
              progress={state.trackProgress}
              status={state.status}
              source={state.source}
              serverUpdatedAt={state.updatedAt}
              isRadioParadise={isRadioParadise}
              embedded
            />

            {renderNextTrackStrip('faceplate')}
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
            </div>

            <div aria-hidden="true" className="flex-1 grid grid-cols-20 gap-1 items-center h-3">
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
      </main>
    </div>
  );
};
