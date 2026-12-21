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

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 1000;
}

function segmentColor(segIndex: number): { fill: string; glow: string } {
  // Bottom 7 segments: classic Alpine warm cream-amber
  if (segIndex <= 6) {
    return {
      fill: segIndex < 3 ? '#E9BF5C' : '#F4D57D',
      glow: 'rgba(244, 207, 109, 0.35)',
    };
  }
  // Middle 2 segments (0 dB crossover): crimson-coral
  if (segIndex <= 8) {
    return {
      fill: '#EF4444',
      glow: 'rgba(239, 68, 68, 0.45)',
    };
  }
  // Upper 7 segments: iconic Alpine ice-cyan / sky-blue
  return {
    fill: segIndex >= 13 ? '#67E8F9' : '#38BDF8',
    glow: 'rgba(56, 189, 248, 0.42)',
  };
}

export const VfdSpectrum: React.FC<VfdSpectrumProps> = ({
  status,
  source,
  volume,
  muted,
  trackSeed,
}) => {
  const [mode, setMode] = useState<VfdMode>('spectrum');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const levelsRef = useRef<number[]>(Array(NUM_COLS).fill(0.08));
  const peaksRef = useRef<number[]>(Array(NUM_COLS).fill(0.08));
  const peakHoldTimersRef = useRef<number[]>(Array(NUM_COLS).fill(0));

  const isPlaying = status === 'playing';
  const isBuffering = status === 'buffering';

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const seedOffset = hashString(trackSeed || 'BORIX') * 0.017;

    let width = 0;
    let height = 0;
    let rafId = 0;
    let lastTime = performance.now();

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(220, Math.floor(rect.width));
      height = Math.max(112, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // Band weighting curve so bass/mids feel warm and highs shimmer naturally
    const bandWeights = [0.88, 0.96, 1.0, 0.94, 0.86, 0.78, 0.66];

    const drawFrame = (now: number) => {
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
            target = (0.34 + 0.22 * Math.sin(band * 0.9 + seedOffset)) * volFactor * modeScale;
          } else {
            const speed = mode === 'calm' ? 0.55 : 1.0;
            const phase = band * 1.13 + (isRight ? 0.34 : 0) + seedOffset;
            // Rhythmic bass thump + harmonic vocal/mid wave + crisp treble sparkle
            const beatPulse =
              band <= 1
                ? Math.pow(0.5 + 0.5 * Math.sin(t * 4.4 * speed + seedOffset), 2.4) * 0.34
                : 0;
            const waveA = 0.5 + 0.5 * Math.sin(t * (2.6 + band * 0.65) * speed + phase);
            const waveB = 0.5 + 0.5 * Math.sin(t * (5.1 + band * 1.18) * speed - phase * 1.7);
            const waveC = 0.5 + 0.5 * Math.cos(t * (8.2 + band * 0.9) * speed + col * 0.8);
            const raw = (waveA * 0.42 + waveB * 0.36 + waveC * 0.22 + beatPulse) * bandWeights[band];
            target = Math.max(0.14, Math.min(0.98, raw * volFactor * modeScale));
          }
        } else if (isBuffering) {
          const sweep = 0.5 + 0.5 * Math.sin(t * 5 - col * 0.45);
          target = 0.1 + sweep * 0.28;
        } else if (status === 'paused') {
          target = 0.12;
        } else {
          target = 0.05;
        }

        // Fast attack, smooth analog VFD decay
        const smoothing = target > levels[col] ? (mode === 'calm' ? 7 : 15) : mode === 'calm' ? 3.5 : 6.5;
        levels[col] += (target - levels[col]) * Math.min(1, dt * smoothing);

        // Peak-hold physics
        if (levels[col] >= peaks[col]) {
          peaks[col] = levels[col];
          holdTimers[col] = mode === 'peak' ? 0.72 : 0.32;
        } else {
          if (holdTimers[col] > 0) {
            holdTimers[col] -= dt;
          } else {
            const fallRate = mode === 'peak' ? 0.28 : 0.65;
            peaks[col] = Math.max(levels[col], peaks[col] - dt * fallRate);
          }
        }
      }

      // Render Alpine VFD Matrix
      ctx.clearRect(0, 0, width, height);

      const padX = 6;
      const padTop = 6;
      const padBottom = 6;
      const usableW = width - padX * 2;
      const usableH = height - padTop - padBottom;

      const bandGap = Math.max(6, Math.floor(usableW * 0.028));
      const colPairGap = 2;
      const totalBandGaps = bandGap * (NUM_BANDS - 1);
      const bandWidth = (usableW - totalBandGaps) / NUM_BANDS;
      const colWidth = Math.max(4, (bandWidth - colPairGap) / 2);

      const segGap = 2.5;
      const segHeight = Math.max(2.5, (usableH - segGap * (NUM_SEGMENTS - 1)) / NUM_SEGMENTS);

      // Subtle crimson 0 dB center reference hairline across the entire VFD glass
      const zeroDbSegY = padTop + (NUM_SEGMENTS - 1 - 7.5) * (segHeight + segGap);
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, Math.round(zeroDbSegY) + 0.5);
      ctx.lineTo(width - padX, Math.round(zeroDbSegY) + 0.5);
      ctx.stroke();
      ctx.restore();

      for (let band = 0; band < NUM_BANDS; band++) {
        const bandX = padX + band * (bandWidth + bandGap);
        for (let sub = 0; sub < 2; sub++) {
          const col = band * 2 + sub;
          const x = bandX + sub * (colWidth + colPairGap);

          const litCount = Math.round(levels[col] * NUM_SEGMENTS);
          const peakIndex = Math.min(
            NUM_SEGMENTS - 1,
            Math.max(0, Math.round(peaks[col] * NUM_SEGMENTS) - 1)
          );
          const showPeak = isPlaying && mode !== 'calm' && peakIndex >= litCount && peaks[col] > 0.14;

          for (let seg = 0; seg < NUM_SEGMENTS; seg++) {
            const y = padTop + (NUM_SEGMENTS - 1 - seg) * (segHeight + segGap);
            const isLit = seg < litCount;
            const isPeakCap = showPeak && seg === peakIndex;

            if (isLit || isPeakCap) {
              const { fill, glow } = segmentColor(seg);
              ctx.save();
              ctx.shadowColor = glow;
              ctx.shadowBlur = isPeakCap ? 7 : 5;
              ctx.fillStyle = fill;
              ctx.fillRect(x, y, colWidth, segHeight);
              ctx.restore();
            } else {
              // Unlit ghost VFD phosphor matrix
              ctx.fillStyle = seg === 7 || seg === 8
                ? 'rgba(239, 68, 68, 0.09)'
                : 'rgba(255, 255, 255, 0.055)';
              ctx.fillRect(x, y, colWidth, segHeight);
            }
          }
        }
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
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
          <span className="px-1.5 py-0.5 rounded-xs bg-amber-400 text-[#0B0A09] font-bold tracking-wider">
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

        {/* Display Mode Controls (inspired by Alpine VFD top curve indicators) */}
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
                className={`px-2 py-0.5 rounded-xs border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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

      {/* Segmented Alpine VFD Canvas */}
      <div ref={containerRef} className="relative flex-1 min-h-[124px] w-full my-2">
        <canvas ref={canvasRef} className="block w-full h-full" />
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
