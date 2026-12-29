import React, { useEffect, useRef, useState } from 'react';
import type { PlaybackSource, PlaybackStatus } from '../shared/types';

type VfdMode = 'spectrum' | 'peak' | 'calm';

interface VfdSpectrumProps {
  status: PlaybackStatus;
  source: PlaybackSource;
  volume: number;
  muted: boolean;
  trackSeed: string;
}

const BAND_LABELS = ['63', '160', '400', '1K', '2.5K', '6.3K', '16K'];
const NUM_BANDS = BAND_LABELS.length;
const NUM_COLS = NUM_BANDS * 2; // Dual-column Alpine TDA-5641 VFD style (14 columns)
const NUM_SEGMENTS = 16;
// Pre-computed top-to-bottom segment indices (15 down to 0) for crisp CSS Grid rendering
const SEGMENT_INDICES_TOP_DOWN = Array.from({ length: NUM_SEGMENTS }, (_, i) => NUM_SEGMENTS - 1 - i);
const BAND_WEIGHTS = [0.88, 0.96, 1.0, 0.94, 0.86, 0.78, 0.66];

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 1000;
}

function segmentColors(segIndex: number): { fill: string; off: string; glow: string } {
  // Bottom 7 segments: classic Alpine warm cream-amber
  if (segIndex <= 6) {
    return {
      fill: segIndex < 3 ? '#E9BF5C' : '#F4D57D',
      off: 'rgba(255, 255, 255, 0.06)',
      glow: '0 0 6px rgba(244, 207, 109, 0.45)',
    };
  }
  // Middle 2 segments (0 dB crossover): crimson-coral
  if (segIndex <= 8) {
    return {
      fill: '#EF4444',
      off: 'rgba(239, 68, 68, 0.11)',
      glow: '0 0 7px rgba(239, 68, 68, 0.55)',
    };
  }
  // Upper 7 segments: iconic Alpine ice-cyan / sky-blue
  return {
    fill: segIndex >= 13 ? '#67E8F9' : '#38BDF8',
    off: 'rgba(255, 255, 255, 0.06)',
    glow: '0 0 7px rgba(56, 189, 248, 0.5)',
  };
}

const SEGMENT_PALETTE = Array.from({ length: NUM_SEGMENTS }, (_, seg) => segmentColors(seg));

export const VfdSpectrum: React.FC<VfdSpectrumProps> = ({
  status,
  source,
  volume,
  muted,
  trackSeed,
}) => {
  const [mode, setMode] = useState<VfdMode>('spectrum');

  // Pre-cached DOM element refs for all 14x16 phosphor segments (zero React re-renders per frame,
  // zero canvas/ResizeObserver issues on iPadOS Safari and standalone PWAs).
  const segElementsRef = useRef<Array<HTMLSpanElement | null>>(
    Array(NUM_COLS * NUM_SEGMENTS).fill(null)
  );
  // Track last painted state per segment: 0 = unlit, 1 = lit, 2 = peak cap
  const segPaintStateRef = useRef<Uint8Array>(new Uint8Array(NUM_COLS * NUM_SEGMENTS));

  const levelsRef = useRef<number[]>(Array(NUM_COLS).fill(0.08));
  const peaksRef = useRef<number[]>(Array(NUM_COLS).fill(0.08));
  const peakHoldTimersRef = useRef<number[]>(Array(NUM_COLS).fill(0));

  const isPlaying = status === 'playing';
  const isBuffering = status === 'buffering';

  useEffect(() => {
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const seedOffset = hashString(trackSeed || 'BORIX') * 0.017;

    let rafId = 0;
    let lastTime = performance.now();

    const paintColumn = (col: number, litCount: number, peakIndex: number, showPeak: boolean) => {
      const elements = segElementsRef.current;
      const paintState = segPaintStateRef.current;
      const baseOffset = col * NUM_SEGMENTS;

      for (let seg = 0; seg < NUM_SEGMENTS; seg++) {
        const idx = baseOffset + seg;
        const el = elements[idx];
        if (!el) continue;

        const isPeakCap = showPeak && seg === peakIndex;
        const isLit = seg < litCount;
        const nextState = isPeakCap ? 2 : isLit ? 1 : 0;

        if (paintState[idx] !== nextState) {
          paintState[idx] = nextState;
          const palette = SEGMENT_PALETTE[seg];
          if (nextState === 2) {
            el.style.backgroundColor = palette.fill;
            el.style.boxShadow = palette.glow;
          } else if (nextState === 1) {
            el.style.backgroundColor = palette.fill;
            el.style.boxShadow = 'none';
          } else {
            el.style.backgroundColor = palette.off;
            el.style.boxShadow = 'none';
          }
        }
      }
    };

    const stepAndPaint = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      const t = now * 0.001;
      const levels = levelsRef.current;
      const peaks = peaksRef.current;
      const holdTimers = peakHoldTimersRef.current;

      // Volume scales energy gently so quiet listening still animates nicely
      const volFactor = muted ? 0.14 : 0.38 + (Math.max(0, Math.min(100, volume)) / 100) * 0.62;
      const modeScale = mode === 'calm' ? 0.68 : 1.0;

      for (let col = 0; col < NUM_COLS; col++) {
        const band = Math.floor(col / 2);
        const isRight = col % 2 === 1;
        let target = 0.06;

        if (isPlaying) {
          if (reducedMotion) {
            target = (0.38 + 0.24 * Math.sin(band * 0.9 + seedOffset)) * volFactor * modeScale;
          } else {
            const speed = mode === 'calm' ? 0.55 : 1.0;
            const phase = band * 1.13 + (isRight ? 0.34 : 0) + seedOffset;
            const beatPulse =
              band <= 1
                ? Math.pow(0.5 + 0.5 * Math.sin(t * 4.4 * speed + seedOffset), 2.4) * 0.34
                : 0;
            const waveA = 0.5 + 0.5 * Math.sin(t * (2.6 + band * 0.65) * speed + phase);
            const waveB = 0.5 + 0.5 * Math.sin(t * (5.1 + band * 1.18) * speed - phase * 1.7);
            const waveC = 0.5 + 0.5 * Math.cos(t * (8.2 + band * 0.9) * speed + col * 0.8);
            const raw = (waveA * 0.42 + waveB * 0.36 + waveC * 0.22 + beatPulse) * BAND_WEIGHTS[band];
            target = Math.max(0.14, Math.min(0.98, raw * volFactor * modeScale));
          }
        } else if (isBuffering) {
          const sweep = 0.5 + 0.5 * Math.sin(t * 5 - col * 0.45);
          target = 0.1 + sweep * 0.28;
        } else if (status === 'paused') {
          target = 0.12;
        } else {
          target = 0.06;
        }

        if (reducedMotion) {
          levels[col] = target;
          peaks[col] = target;
        } else {
          const smoothing = target > levels[col] ? (mode === 'calm' ? 7 : 15) : mode === 'calm' ? 3.5 : 6.5;
          levels[col] += (target - levels[col]) * Math.min(1, dt * smoothing);

          if (levels[col] >= peaks[col]) {
            peaks[col] = levels[col];
            holdTimers[col] = mode === 'peak' ? 0.72 : 0.32;
          } else if (holdTimers[col] > 0) {
            holdTimers[col] -= dt;
          } else {
            const fallRate = mode === 'peak' ? 0.28 : 0.65;
            peaks[col] = Math.max(levels[col], peaks[col] - dt * fallRate);
          }
        }

        const litCount = Math.round(levels[col] * NUM_SEGMENTS);
        const peakIndex = Math.min(
          NUM_SEGMENTS - 1,
          Math.max(0, Math.round(peaks[col] * NUM_SEGMENTS) - 1)
        );
        const showPeak =
          !reducedMotion && isPlaying && mode !== 'calm' && peakIndex >= litCount && peaks[col] > 0.14;

        paintColumn(col, litCount, peakIndex, showPeak);
      }
    };

    const drawLoop = (now: number) => {
      stepAndPaint(now);
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawLoop);
      }
    };

    // Paint immediately on mount/state change so the EQ is visible on frame 0 even under reduced motion
    stepAndPaint(performance.now());
    if (!reducedMotion) {
      rafId = window.requestAnimationFrame(drawLoop);
    }

    const handleResumeVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastTime = performance.now();
        stepAndPaint(lastTime);
      }
    };

    document.addEventListener('visibilitychange', handleResumeVisibility);
    window.addEventListener('pageshow', handleResumeVisibility);

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      document.removeEventListener('visibilitychange', handleResumeVisibility);
      window.removeEventListener('pageshow', handleResumeVisibility);
    };
  }, [isPlaying, isBuffering, status, volume, muted, mode, trackSeed]);

  const sourceLabel =
    source === 'spotify' ? 'SPOTIFY' : source === 'radio' ? 'RADIO' : 'STANDBY';
  const stateLabel =
    status === 'playing'
      ? muted
        ? 'MUTED'
        : 'LIVE'
      : status === 'paused'
        ? 'PAUSED'
        : status === 'buffering'
          ? 'SYNC'
          : 'IDLE';

  return (
    <div
      aria-label="7-Band VFD Graphic Spectrum Analyzer"
      className="h-full flex flex-col justify-between rounded-lg border border-[#2D2722] bg-[#0B0A09] px-4 py-3.5 shadow-[inset_0_2px_12px_rgba(0,0,0,0.85)] select-none"
    >
      {/* Top Alpine VFD Indicator Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.08]">
        <div className="flex items-center gap-2.5 font-mono text-[11px] tabular-nums">
          <span className="px-1.5 py-0.5 rounded-[2px] bg-amber-400 text-[#0B0A09] font-bold tracking-wider">
            EQ
          </span>
          <span className="text-[#F4D57D] font-semibold tracking-[0.14em]">
            {sourceLabel}
          </span>
          <span className="text-white/25" aria-hidden="true">
            ·
          </span>
          <span
            className={
              status === 'playing' && !muted
                ? 'text-cyan-300 font-medium tracking-wider'
                : 'text-amber-200/55 tracking-wider'
            }
          >
            {stateLabel}
          </span>
        </div>

        {/* Display Mode Controls */}
        <div
          role="group"
          aria-label="Spectrum display style"
          className="flex items-center gap-1 font-mono text-[10px] tracking-wider"
        >
          {(
            [
              { id: 'spectrum' as VfdMode, label: 'SPECTRUM' },
              { id: 'peak' as VfdMode, label: 'PEAK' },
              { id: 'calm' as VfdMode, label: 'CALM' },
            ] as const
          ).map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setMode(item.id)}
                className={`px-2 py-0.5 rounded-[2px] border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-red-400/80 text-cyan-200 bg-red-500/10'
                    : 'border-transparent text-cyan-200/45 hover:text-cyan-200/80'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Pure CSS Grid Alpine VFD Matrix (guaranteed non-zero height & zero canvas/Safari bugs) */}
      <div className="relative flex-1 min-h-[126px] w-full my-2 px-1 py-1">
        {/* Subtle crimson 0 dB center reference hairline across the VFD glass */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-1 top-1/2 -translate-y-px border-t border-red-500/25"
        />

        <div
          aria-hidden="true"
          className="relative grid grid-cols-7 gap-2 sm:gap-2.5 h-full w-full"
        >
          {BAND_LABELS.map((bandLabel, bandIdx) => (
            <div key={bandLabel} className="grid grid-cols-2 gap-[2px] h-full">
              {[0, 1].map((sub) => {
                const col = bandIdx * 2 + sub;
                return (
                  <div
                    key={col}
                    className="grid grid-rows-[repeat(16,minmax(6px,1fr))] gap-[2px] h-full"
                  >
                    {SEGMENT_INDICES_TOP_DOWN.map((seg) => {
                      const idx = col * NUM_SEGMENTS + seg;
                      const isZeroDb = seg === 7 || seg === 8;
                      return (
                        <span
                          key={seg}
                          ref={(node) => {
                            segElementsRef.current[idx] = node;
                          }}
                          className={`block w-full h-full rounded-[1px] ${
                            isZeroDb ? 'bg-red-500/[0.11]' : 'bg-white/[0.06]'
                          }`}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* 7-Band Hz Frequency Scale Row */}
      <div className="grid grid-cols-7 gap-1 pt-1 border-t border-white/[0.06] text-center font-mono text-[10px] tabular-nums tracking-wide text-cyan-300/80">
        {BAND_LABELS.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
    </div>
  );
};
