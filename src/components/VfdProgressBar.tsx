import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PlaybackSource, PlaybackStatus, TrackProgress } from '../shared/types';

const TIME_MODE_STORAGE_KEY = 'borix:timeDisplayMode';

interface VfdProgressBarProps {
  progress: TrackProgress | null;
  status: PlaybackStatus;
  source: PlaybackSource;
  serverUpdatedAt?: string;
  isRadioParadise?: boolean;
  embedded?: boolean;
}

function readStoredRemainingPref(): boolean {
  try {
    return window.localStorage.getItem(TIME_MODE_STORAGE_KEY) === 'remaining';
  } catch {
    return false;
  }
}

function formatTrackTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const secStr = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${secStr}`;
  }
  return `${String(minutes).padStart(2, '0')}:${secStr}`;
}

export const VfdProgressBar: React.FC<VfdProgressBarProps> = ({
  progress,
  status,
  source,
  serverUpdatedAt,
  isRadioParadise = false,
  embedded = false,
}) => {
  const [showRemaining, setShowRemaining] = useState<boolean>(() => readStoredRemainingPref());
  const [segmentCount, setSegmentCount] = useState<number>(44);
  const trackContainerRef = useRef<HTMLDivElement | null>(null);

  const shouldShow = Boolean(
    progress &&
      Number.isFinite(progress.durationMs) &&
      progress.durationMs > 0 &&
      (source === 'spotify' || (source === 'radio' && isRadioParadise))
  );

  // Anchor progress in local client monotonic wall-clock time when each server snapshot arrives
  // so minor clock skew between the Raspberry Pi and browser never causes jumps.
  const anchorRef = useRef<{ positionMs: number; receivedAt: number; durationMs: number }>({
    positionMs: 0,
    receivedAt: Date.now(),
    durationMs: 0,
  });

  const [livePositionMs, setLivePositionMs] = useState<number>(() =>
    progress ? Math.max(0, Math.min(progress.durationMs, progress.positionMs)) : 0
  );

  useEffect(() => {
    if (!progress || !Number.isFinite(progress.durationMs) || progress.durationMs <= 0) {
      anchorRef.current = { positionMs: 0, receivedAt: Date.now(), durationMs: 0 };
      setLivePositionMs(0);
      return;
    }

    const parsedUpdatedAt = serverUpdatedAt ? Date.parse(serverUpdatedAt) : NaN;
    const serverAgeMs =
      status === 'playing' &&
      Number.isFinite(parsedUpdatedAt) &&
      Number.isFinite(progress.syncedAt)
        ? Math.max(0, Math.min(30_000, parsedUpdatedAt - progress.syncedAt))
        : 0;

    const anchoredPos = Math.max(
      0,
      Math.min(progress.durationMs, Math.round(progress.positionMs + serverAgeMs))
    );
    anchorRef.current = {
      positionMs: anchoredPos,
      receivedAt: Date.now(),
      durationMs: progress.durationMs,
    };
    setLivePositionMs(anchoredPos);
  }, [progress?.positionMs, progress?.durationMs, progress?.syncedAt, serverUpdatedAt, status]);

  useEffect(() => {
    if (!shouldShow || status !== 'playing') return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const tickMs = reducedMotion ? 1000 : 250;

    const tick = () => {
      const anchor = anchorRef.current;
      if (anchor.durationMs <= 0) return;
      const elapsed = Math.max(0, Date.now() - anchor.receivedAt);
      const next = Math.max(0, Math.min(anchor.durationMs, anchor.positionMs + elapsed));
      setLivePositionMs(next);
    };

    tick();
    const timer = window.setInterval(tick, tickMs);
    return () => window.clearInterval(timer);
  }, [shouldShow, status]);

  // Adapt LED brick count cleanly to container width so bricks always stay crisp and evenly spaced
  useEffect(() => {
    if (!shouldShow) return;
    const el = trackContainerRef.current;
    if (!el) return;

    const updateCount = () => {
      const width = el.getBoundingClientRect().width;
      if (width <= 0) return;
      // Target ~10px per brick+gap for classic Alpine segmented bar rhythm
      const nextCount = Math.max(20, Math.min(60, Math.floor(width / 10)));
      setSegmentCount(nextCount);
    };

    updateCount();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateCount);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateCount);
    return () => window.removeEventListener('resize', updateCount);
  }, [shouldShow]);

  const handleToggleTimeMode = () => {
    setShowRemaining((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(TIME_MODE_STORAGE_KEY, next ? 'remaining' : 'elapsed');
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  };

  const segments = useMemo(() => Array.from({ length: segmentCount }, (_, i) => i), [segmentCount]);

  if (!shouldShow || !progress) {
    return null;
  }

  const durationMs = progress.durationMs;
  const clampedPosMs = Math.max(0, Math.min(durationMs, livePositionMs));
  const ratio = durationMs > 0 ? clampedPosMs / durationMs : 0;
  const litSegments = Math.min(segmentCount, Math.max(0, Math.round(ratio * segmentCount)));
  const endZoneStart = Math.floor(segmentCount * 0.9);

  const elapsedSeconds = Math.floor(clampedPosMs / 1000);
  const totalSeconds = Math.max(1, Math.floor(durationMs / 1000));
  const remainingSeconds = Math.max(0, totalSeconds - elapsedSeconds);

  const elapsedFormatted = formatTrackTime(elapsedSeconds * 1000);
  const remainingFormatted = `-${formatTrackTime(remainingSeconds * 1000)}`;
  const totalFormatted = formatTrackTime(totalSeconds * 1000);

  return (
    <div
      aria-label="Track playback progress"
      className={
        embedded
          ? 'rounded-lg border border-[#2D2722] bg-[#0B0A09] px-3.5 py-2.5 sm:px-4 shadow-[inset_0_2px_10px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.04)] lg:rounded-none lg:border-0 lg:border-t lg:border-white/[0.08] lg:bg-transparent lg:shadow-none lg:px-6 lg:py-3.5 select-none'
          : 'rounded-lg border border-[#2D2722] bg-[#0B0A09] px-3.5 py-2.5 sm:px-4 shadow-[inset_0_2px_10px_rgba(0,0,0,0.85)] select-none'
      }
    >
      <div className="flex items-center gap-3 sm:gap-4">
        {/* Left: Clickable Elapsed / Remaining VFD Counter */}
        <button
          type="button"
          onClick={handleToggleTimeMode}
          aria-pressed={showRemaining}
          aria-label={
            showRemaining
              ? `Time remaining ${formatTrackTime(remainingSeconds * 1000)}. Click to show time elapsed.`
              : `Time elapsed ${elapsedFormatted}. Click to show time remaining.`
          }
          title={showRemaining ? 'Click to show elapsed time' : 'Click to show time remaining'}
          className="group min-h-[36px] min-w-[68px] sm:min-w-[78px] px-2 py-1 -my-1 -ml-1 rounded-md text-left hover:bg-white/[0.06] active:bg-white/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 transition-colors cursor-pointer shrink-0"
        >
          <span className="block font-mono text-[9px] leading-none tracking-[0.16em] text-white/45 group-hover:text-white/70 transition-colors">
            {showRemaining ? 'REMAIN' : 'ELAPSED'}
          </span>
          <span
            className={`mt-1 block font-mono tabular-nums text-xs sm:text-sm font-semibold leading-none tracking-wider ${
              showRemaining
                ? 'text-[#67E8F9] [text-shadow:0_0_8px_rgba(103,232,249,0.4)]'
                : 'text-[#F4D57D] [text-shadow:0_0_8px_rgba(244,213,125,0.35)]'
            }`}
          >
            {showRemaining ? remainingFormatted : elapsedFormatted}
          </span>
        </button>

        {/* Center: Non-Interactive Segmented Alpine VFD Bar */}
        <div
          ref={trackContainerRef}
          role="progressbar"
          aria-label="Track progress (read-only)"
          aria-readonly="true"
          aria-valuemin={0}
          aria-valuemax={totalSeconds}
          aria-valuenow={elapsedSeconds}
          aria-valuetext={`${elapsedFormatted} of ${totalFormatted}`}
          className="flex-1 min-w-0 pointer-events-none flex flex-col gap-1.5"
        >
          <div aria-hidden="true" className="flex items-center gap-[3px] h-3.5 w-full">
            {segments.map((idx) => {
              const isLit = idx < litSegments;
              const isLeadSegment =
                isLit && idx === litSegments - 1 && (status === 'playing' || status === 'buffering');
              const isEndZone = idx >= endZoneStart;

              let brickClass: string;
              if (isLeadSegment) {
                brickClass =
                  'bg-[#67E8F9] shadow-[0_0_8px_rgba(103,232,249,0.7)] h-3.5';
              } else if (isLit && isEndZone) {
                brickClass =
                  'bg-[#EF4444] shadow-[0_0_6px_rgba(239,68,68,0.5)] h-3';
              } else if (isLit) {
                brickClass =
                  idx < Math.floor(segmentCount * 0.45)
                    ? 'bg-[#E9BF5C] shadow-[0_0_5px_rgba(233,191,92,0.35)] h-3'
                    : 'bg-[#F4D57D] shadow-[0_0_5px_rgba(244,213,125,0.4)] h-3';
              } else if (isEndZone) {
                brickClass = 'bg-red-500/[0.12] h-3';
              } else {
                brickClass = 'bg-white/[0.06] h-3';
              }

              return (
                <span
                  key={idx}
                  className={`flex-1 rounded-[1px] transition-colors duration-150 ${brickClass}`}
                />
              );
            })}
          </div>

          {/* Subtle Recessed VFD Calibration Scale */}
          <div
            aria-hidden="true"
            className="relative h-1 border-t border-white/[0.07]"
          >
            <span className="absolute left-0 top-0 w-px h-1 bg-white/25" />
            <span className="absolute left-1/4 top-0 w-px h-1 bg-white/15" />
            <span className="absolute left-1/2 top-0 w-px h-1.5 bg-red-400/45" />
            <span className="absolute left-3/4 top-0 w-px h-1 bg-white/15" />
            <span className="absolute right-0 top-0 w-px h-1 bg-white/25" />
          </div>
        </div>

        {/* Right: Total Track Duration VFD Readout */}
        <div className="min-w-[54px] sm:min-w-[62px] text-right shrink-0">
          <span className="block font-mono text-[9px] leading-none tracking-[0.16em] text-white/40">
            TOTAL
          </span>
          <span className="mt-1 block font-mono tabular-nums text-xs sm:text-sm font-medium leading-none tracking-wider text-cyan-200/80">
            {totalFormatted}
          </span>
        </div>
      </div>
    </div>
  );
};
