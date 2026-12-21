import React, { useCallback, useRef } from 'react';
import { Minus, Plus, Volume2, VolumeX } from 'lucide-react';

interface RotaryVolumeKnobProps {
  volume: number;
  maxVolume: number;
  muted: boolean;
  onChangeVolume: (nextVolume: number) => void;
  onToggleMute: () => void;
}

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;

export const RotaryVolumeKnob: React.FC<RotaryVolumeKnobProps> = ({
  volume,
  maxVolume,
  muted,
  onChangeVolume,
  onToggleMute,
}) => {
  const dragRef = useRef<{ startY: number; startVol: number } | null>(null);
  const clampedVol = Math.max(0, Math.min(maxVolume, volume));
  const ratio = maxVolume > 0 ? clampedVol / maxVolume : 0;
  const angle = MIN_ANGLE + ratio * (MAX_ANGLE - MIN_ANGLE);

  // Approximate dB readout for analog receiver realism
  const dbLabel =
    muted || clampedVol === 0
      ? '-∞ dB'
      : `${(20 * Math.log10(Math.max(0.01, clampedVol / 100))).toFixed(1)} dB`;

  const commitVolume = useCallback(
    (raw: number) => {
      const next = Math.max(0, Math.min(maxVolume, Math.round(raw)));
      if (next !== clampedVol) {
        onChangeVolume(next);
      }
    },
    [clampedVol, maxVolume, onChangeVolume]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVol: clampedVol };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const deltaY = dragRef.current.startY - e.clientY;
    const nextVol = dragRef.current.startVol + deltaY * 0.65;
    commitVolume(nextVol);
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 3 : -3;
    commitVolume(clampedVol + step);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      commitVolume(clampedVol + 5);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      commitVolume(clampedVol - 5);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      onToggleMute();
    }
  };

  // Arc stroke math (radius 58, 270 deg sweep = 0.75 * circumference)
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.75;
  const filledLength = muted ? 0 : arcLength * ratio;

  return (
    <div className="flex flex-col items-center">
      {/* Rotary Dial Assembly */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="Master Volume"
        aria-valuemin={0}
        aria-valuemax={maxVolume}
        aria-valuenow={muted ? 0 : clampedVol}
        aria-valuetext={muted ? 'Muted' : `${clampedVol} percent`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        className="relative w-40 h-40 flex items-center justify-center cursor-ns-resize select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded-full"
      >
        <svg viewBox="0 0 144 144" className="w-full h-full -rotate-[225deg]">
          {/* Background track arc */}
          <circle
            cx="72"
            cy="72"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="5"
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeLinecap="round"
            className="text-[#E3DDD2] dark:text-[#2D2722]"
          />
          {/* Active amber level arc */}
          <circle
            cx="72"
            cy="72"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="5"
            strokeDasharray={`${filledLength} ${circumference}`}
            strokeLinecap="round"
            className={
              muted
                ? 'text-[#A89F92] dark:text-[#574E45]'
                : 'text-amber-600 dark:text-amber-400 transition-all duration-100'
            }
          />
        </svg>

        {/* Machined brushed knob cap */}
        <div
          style={{ transform: `rotate(${angle}deg)` }}
          className="absolute w-24 h-24 rounded-full border border-[#CFC7B9] dark:border-[#3C352D] bg-gradient-to-b from-[#FAF8F3] to-[#E6DFD2] dark:from-[#2C2722] dark:to-[#181512] shadow-md flex items-start justify-center pt-2.5 transition-transform duration-75"
        >
          <span
            className={`w-1 h-4 rounded-full ${
              muted
                ? 'bg-[#A1978A] dark:bg-[#5E564C]'
                : 'bg-amber-600 dark:bg-amber-400 shadow-[0_0_6px_rgba(245,158,11,0.55)]'
            }`}
          />
        </div>

        {/* Center readout caption under knob */}
        <div className="absolute -bottom-1 flex flex-col items-center pointer-events-none">
          <span className="text-xs font-mono tabular-nums font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
            {muted ? 'MUTED' : `${clampedVol}%`}
          </span>
        </div>
      </div>

      {/* Numeric dB & fine controls */}
      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          onClick={() => commitVolume(clampedVol - 5)}
          aria-label="Decrease volume"
          className="w-10 h-10 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center justify-center transition-colors cursor-pointer"
        >
          <Minus className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onToggleMute}
          className={`h-10 px-4 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 flex items-center gap-2 transition-colors cursor-pointer ${
            muted
              ? 'border-amber-600/50 bg-amber-600/10 text-amber-800 dark:text-amber-300'
              : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60'
          }`}
        >
          {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          <span>{muted ? 'Unmute' : 'Mute'}</span>
        </button>

        <button
          type="button"
          onClick={() => commitVolume(clampedVol + 5)}
          aria-label="Increase volume"
          className="w-10 h-10 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#171412] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center justify-center transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Linear fine slider + dB readout */}
      <div className="mt-4 w-full max-w-[240px]">
        <input
          type="range"
          min={0}
          max={maxVolume}
          value={muted ? 0 : clampedVol}
          onChange={(e) => commitVolume(Number(e.target.value))}
          aria-label="Fine volume slider"
          className="w-full accent-amber-600 dark:accent-amber-400 cursor-pointer"
        />
        <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-[#6E655B] dark:text-[#9A9083]">
          <span>0%</span>
          <span>{dbLabel}</span>
          <span>Max {maxVolume}%</span>
        </div>
      </div>
    </div>
  );
};
