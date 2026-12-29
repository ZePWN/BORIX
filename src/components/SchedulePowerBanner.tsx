import React from 'react';
import { Power, PowerOff } from 'lucide-react';
import type { ScheduleStatus } from '../shared/types';

interface SchedulePowerBannerProps {
  scheduleStatus: ScheduleStatus;
  isAdmin: boolean;
  onAdminTurnOnOverride?: () => void;
}

export const SchedulePowerBanner: React.FC<SchedulePowerBannerProps> = ({
  scheduleStatus,
  isAdmin,
  onAdminTurnOnOverride,
}) => {
  if (!scheduleStatus.fadeOutActive && !scheduleStatus.powerOffLocked) {
    return null;
  }

  if (scheduleStatus.fadeOutActive) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="rounded-xl border border-amber-600/45 dark:border-amber-400/40 bg-amber-50 dark:bg-amber-950/25 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5 text-sm text-amber-950 dark:text-amber-200 min-w-0">
          <PowerOff className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
          <span>
            <strong className="font-display font-extrabold tracking-[0.06em]">BORIX</strong> is fading out for scheduled shutoff{' '}
            <span className="font-mono tabular-nums font-semibold">
              ({scheduleStatus.fadeOutSecondsLeft}s left)
            </span>
            ...
          </span>
        </div>
        {isAdmin && onAdminTurnOnOverride && (
          <button
            type="button"
            onClick={onAdminTurnOnOverride}
            className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Power className="w-3.5 h-3.5" />
            <span>Cancel &amp; Keep On</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-xl border border-red-600/35 dark:border-red-400/35 bg-red-50/90 dark:bg-red-950/25 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2.5 text-sm text-red-950 dark:text-red-200 min-w-0">
        <PowerOff className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0" />
        <span>
          <strong className="font-display font-extrabold tracking-[0.06em]">BORIX</strong> is turned off by schedule
          {scheduleStatus.nextTurnOn ? (
            <>
              {' '}· Next Turn On:{' '}
              <span className="font-mono tabular-nums font-semibold">
                {scheduleStatus.nextTurnOn.localTimeLabel}
              </span>
            </>
          ) : null}
          {!isAdmin ? ' · Only an Admin can override.' : ' · Admin override enabled.'}
        </span>
      </div>
      {isAdmin && onAdminTurnOnOverride && (
        <button
          type="button"
          onClick={onAdminTurnOnOverride}
          className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Power className="w-3.5 h-3.5" />
          <span>Override &amp; Turn On</span>
        </button>
      )}
    </div>
  );
};
