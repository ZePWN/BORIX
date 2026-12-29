import React, { useEffect, useRef, useState } from 'react';
import type { PlaybackSource, PlaybackStatus } from '../shared/types';

type VfdMode = 'spectrum' | 'peak' | 'calm';

interface VfdSpectrumProps {
  status: PlaybackStatus;
  source: PlaybackSource;
  volume: number;
  muted: boolean;
  trackSeed: string;
  liveSpectrumEnabled?: boolean;
  embedded?: boolean;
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
  liveSpectrumEnabled = false,
  embedded = false,
}) => {
  const [mode, setMode] = useState<VfdMode>('spectrum');
  const [fftLive, setFftLive] = useState(false);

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
  const liveFrameRef = useRef<Float32Array | null>(null);
  const liveActiveRef = useRef(false);
  const liveLastFrameAtRef = useRef(0);

  const isPlaying = status === 'playing';
  const isBuffering = status === 'buffering';

  // Optional live 7-band binary FFT WebSocket stream from Raspberry Pi PipeWire/PulseAudio monitor
  useEffect(() => {
    if (!liveSpectrumEnabled) {
      liveActiveRef.current = false;
      liveFrameRef.current = null;
      setFftLive(false);
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryDelay = 1500;
    const decoded = new Float32Array(NUM_BANDS);

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, retryDelay);
      retryDelay = Math.min(10000, retryDelay * 1.5);
    };

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      try {
        ws = new WebSocket(`${proto}//${window.location.host}/ws/spectrum`);
        ws.binaryType = 'arraybuffer';
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        retryDelay = 1500;
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          if (event.data.byteLength === NUM_BANDS) {
            const bytes = new Uint8Array(event.data);
            for (let b = 0; b < NUM_BANDS; b++) {
              decoded[b] = bytes[b] / 255;
            }
            liveFrameRef.current = decoded;
            liveLastFrameAtRef.current = performance.now();
            if (!liveActiveRef.current) {
              liveActiveRef.current = true;
              setFftLive(true);
            }
          }
          return;
        }
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data) as { type?: string; active?: boolean };
            if (msg.type === 'status') {
              const nextActive = Boolean(msg.active);
              liveActiveRef.current = nextActive;
              setFftLive(nextActive);
              if (!nextActive) {
                liveFrameRef.current = null;
              }
            }
          } catch {
            // Ignore malformed status frame
          }
        }
      };

      ws.onclose = () => {
        ws = null;
        liveActiveRef.current = false;
        liveFrameRef.current = null;
        setFftLive(false);
        scheduleReconnect();
      };

      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // Ignore
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore
        }
      }
      liveActiveRef.current = false;
      liveFrameRef.current = null;
      setFftLive(false);
    };
  }, [liveSpectrumEnabled]);

  useEffect(() => {
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const seedOffset = hashString(trackSeed || 'BORIX') * 0.017;
    // Crisp hardware-style tick rate (~60 fps normal, ~42 fps reduced motion) using
    // setInterval so iPadOS Safari never stalls the meter when rAF is throttled or Reduce Motion is on.
    const tickMs = reducedMotion ? 24 : 16;

    let timerId: number | null = null;
    let lastTime = performance.now();

    const clearLoop = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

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

    const stepAndPaint = (now: number): boolean => {
      const dt = Math.min(0.08, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      const t = now * 0.001;
      const levels = levelsRef.current;
      const peaks = peaksRef.current;
      const holdTimers = peakHoldTimersRef.current;

      // Volume scales energy gently so quiet listening still shows responsive bars
      const volFactor = muted ? 0.14 : 0.42 + (Math.max(0, Math.min(100, volume)) / 100) * 0.58;
      const modeScale = mode === 'calm' ? 0.72 : 1.0;
      const idleTarget = status === 'paused' ? 0.12 : 0.06;

      const liveFrame =
        liveSpectrumEnabled &&
        liveActiveRef.current &&
        liveFrameRef.current &&
        now - liveLastFrameAtRef.current < 1500
          ? liveFrameRef.current
          : null;

      // Idle / paused / stopped snap immediately unless real FFT audio is actively streaming
      if (!isPlaying && !isBuffering && !liveFrame) {
        for (let col = 0; col < NUM_COLS; col++) {
          levels[col] = idleTarget;
          peaks[col] = idleTarget;
          holdTimers[col] = 0;
          paintColumn(col, Math.round(idleTarget * NUM_SEGMENTS), 0, false);
        }
        return true;
      }

      for (let col = 0; col < NUM_COLS; col++) {
        const band = Math.floor(col / 2);
        const isRight = col % 2 === 1;
        let target = idleTarget;

        if (liveFrame) {
          // Real live audio FFT band level with subtle dual-column balance for classic Alpine VFD width
          const base = liveFrame[band] ?? 0;
          const pairBalance = isRight ? 0.96 : 1.0;
          target = Math.max(0.04, Math.min(1.0, base * pairBalance * modeScale));
        } else if (isPlaying) {
          const speed = mode === 'calm' ? 0.75 : reducedMotion ? 0.95 : 1.15;
          const phase = band * 1.13 + (isRight ? 0.34 : 0) + seedOffset;
          const beatPulse =
            band <= 1
              ? Math.pow(0.5 + 0.5 * Math.sin(t * 5.2 * speed + seedOffset), 2.8) * 0.38
              : 0;
          const waveA = 0.5 + 0.5 * Math.sin(t * (3.4 + band * 0.8) * speed + phase);
          const waveB = 0.5 + 0.5 * Math.sin(t * (6.8 + band * 1.35) * speed - phase * 1.7);
          const waveC = 0.5 + 0.5 * Math.cos(t * (10.5 + band * 1.1) * speed + col * 0.8);
          const raw = (waveA * 0.4 + waveB * 0.36 + waveC * 0.24 + beatPulse) * BAND_WEIGHTS[band];
          target = Math.max(0.14, Math.min(0.98, raw * volFactor * modeScale));
        } else if (isBuffering) {
          const sweep = 0.5 + 0.5 * Math.sin(t * 6.5 - col * 0.45);
          target = 0.1 + sweep * 0.3;
        }

        // Instant attack (zero lag), crisp fast linear falloff like real VFD hardware
        if (target >= levels[col]) {
          levels[col] = target;
        } else {
          const barFallRate = mode === 'calm' ? 1.8 : 3.4;
          levels[col] = Math.max(target, levels[col] - dt * barFallRate);
        }

        if (levels[col] >= peaks[col]) {
          peaks[col] = levels[col];
          holdTimers[col] = mode === 'peak' ? 0.55 : 0.18;
        } else if (holdTimers[col] > 0) {
          holdTimers[col] -= dt;
        } else {
          const peakFallRate = mode === 'peak' ? 0.45 : 1.1;
          peaks[col] = Math.max(levels[col], peaks[col] - dt * peakFallRate);
        }

        const litCount = Math.round(levels[col] * NUM_SEGMENTS);
        const peakIndex = Math.min(
          NUM_SEGMENTS - 1,
          Math.max(0, Math.round(peaks[col] * NUM_SEGMENTS) - 1)
        );
        const showPeak = isPlaying && mode !== 'calm' && peakIndex >= litCount && peaks[col] > 0.14;

        paintColumn(col, litCount, peakIndex, showPeak);
      }

      return false;
    };

    const startLoop = () => {
      if (timerId !== null) return;
      timerId = window.setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        const settled = stepAndPaint(performance.now());
        if (settled) {
          clearLoop();
        }
      }, tickMs);
    };

    // Paint immediately on mount/state change, then keep ticking on a steady interval
    // so iPadOS Safari never freezes the EQ when Reduce Motion is enabled or rAF stalls.
    const initiallySettled = stepAndPaint(performance.now());
    if (!initiallySettled) {
      startLoop();
    }

    const handleResumeVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastTime = performance.now();
        const settled = stepAndPaint(lastTime);
        if (!settled) {
          startLoop();
        }
      }
    };

    document.addEventListener('visibilitychange', handleResumeVisibility);
    window.addEventListener('pageshow', handleResumeVisibility);

    return () => {
      clearLoop();
      document.removeEventListener('visibilitychange', handleResumeVisibility);
      window.removeEventListener('pageshow', handleResumeVisibility);
    };
  }, [isPlaying, isBuffering, status, volume, muted, mode, trackSeed, liveSpectrumEnabled]);

  const sourceLabel =
    source === 'spotify' ? 'SPOTIFY' : source === 'radio' ? 'RADIO' : 'STANDBY';
  const stateLabel =
    status === 'playing'
      ? muted
        ? 'MUTED'
        : fftLive
          ? 'LIVE · FFT'
          : 'LIVE'
      : status === 'paused'
        ? 'PAUSED'
        : status === 'buffering'
          ? 'SYNC'
          : fftLive
            ? 'FFT'
            : 'IDLE';

  return (
    <div
      aria-label="7-Band VFD Graphic Spectrum Analyzer"
      className={
        embedded
          ? 'h-full flex flex-col justify-between rounded-lg border border-[#2D2722] bg-[#0B0A09] px-4 py-3.5 shadow-[inset_0_2px_12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.04)] lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:px-6 lg:py-5 select-none'
          : 'h-full flex flex-col justify-between rounded-lg border border-[#2D2722] bg-[#0B0A09] px-4 py-3.5 shadow-[inset_0_2px_12px_rgba(0,0,0,0.85)] select-none'
      }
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
