import React, { useState } from 'react';
import { CalendarClock, Moon, Power, X } from 'lucide-react';
import type { ScheduleRule, ScheduleStatus } from '../shared/types';
import { borixApi } from '../lib/api';

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatRuleDays(days: number[]): string {
  if (days.length === 7) return 'Every day';
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.join(',') === '1,2,3,4,5') return 'Weekdays';
  if (sorted.join(',') === '0,6') return 'Weekends';
  return sorted.map((d) => DAY_LABELS[d] ?? '').filter(Boolean).join(', ');
}

function formatActionLabel(rule: ScheduleRule): string {
  switch (rule.action) {
    case 'turn_on':
      return 'Turn On & Unlock';
    case 'turn_off':
      return 'Fade Out & Sleep';
    case 'set_volume':
      return `Set Volume (${rule.targetVolume ?? 50}%)`;
    case 'play_station':
      return 'Play Radio Station';
    case 'play_playlist':
      return rule.playlistName ? `Play ${rule.playlistName}` : 'Play Spotify Playlist';
    default:
      return 'Scheduled Action';
  }
}

interface ListenerSchedulesModalProps {
  open: boolean;
  onClose: () => void;
  schedules: ScheduleRule[];
  scheduleStatus: ScheduleStatus;
  sessionToken: string | null;
  onSchedulesUpdated: (rules: ScheduleRule[]) => void;
  onScheduleStatusUpdated: (status: ScheduleStatus) => void;
  onNotify: (message: string) => void;
}

export const ListenerSchedulesModal: React.FC<ListenerSchedulesModalProps> = ({
  open,
  onClose,
  schedules,
  scheduleStatus,
  sessionToken,
  onSchedulesUpdated,
  onScheduleStatusUpdated,
  onNotify,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [powerBusy, setPowerBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleToggle = async (rule: ScheduleRule) => {
    setError(null);
    setBusyId(rule.id);
    try {
      const res = await borixApi.toggleScheduleRule(rule.id, !rule.enabled, sessionToken);
      onSchedulesUpdated(res.rules);
      onScheduleStatusUpdated(res.status);
      onNotify(`${rule.name} turned ${res.rule.enabled ? 'on' : 'off'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update schedule.');
    } finally {
      setBusyId(null);
    }
  };

  const handlePowerToggle = async () => {
    setError(null);
    setPowerBusy(true);
    const nextAction = scheduleStatus.powerOffLocked ? 'turn_on' : 'turn_off';
    try {
      const res = await borixApi.setSchedulePower(nextAction, sessionToken);
      onScheduleStatusUpdated(res.status);
      onNotify(
        nextAction === 'turn_on'
          ? 'BORIX woken up and unlocked.'
          : 'Fade-out sleep started.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not toggle power state.');
    } finally {
      setPowerBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sleep and wake schedules"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
          <div className="flex items-start gap-2.5">
            <CalendarClock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Sleep &amp; Wake Schedules
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                {scheduleStatus.nextEvent
                  ? `Next: ${scheduleStatus.nextEvent.ruleName} · ${scheduleStatus.nextEvent.localTimeLabel}`
                  : 'Toggle existing rules on or off. Rule editing requires Admin sign-in.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close schedules"
            className="p-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-[#6B6257] dark:text-[#A1978A] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sleep / Wake Power Override Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/60 dark:bg-[#141210]">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
              {scheduleStatus.powerOffLocked ? 'Currently Asleep (Locked)' : 'Currently Awake'}
            </p>
            <p className="text-[11px] text-[#6B6257] dark:text-[#9A9083] mt-0.5">
              {scheduleStatus.fadeOutActive
                ? `Fading out (${scheduleStatus.fadeOutSecondsLeft}s left)`
                : scheduleStatus.powerOffLocked
                  ? 'Wake up BORIX to restore playback controls.'
                  : 'Start a smooth fade-out sleep lock.'}
            </p>
          </div>
          <button
            type="button"
            disabled={powerBusy}
            onClick={() => void handlePowerToggle()}
            className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0"
          >
            {scheduleStatus.powerOffLocked ? (
              <>
                <Power className="w-3.5 h-3.5" />
                <span>Wake Up</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5" />
                <span>Sleep Now</span>
              </>
            )}
          </button>
        </div>

        {error && (
          <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>
        )}

        {/* Rule List */}
        {schedules.length === 0 ? (
          <p className="py-8 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
            No schedules configured yet. An Admin can create schedules in Back-Office.
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
            {schedules.map((rule) => {
              const busy = busyId === rule.id;
              return (
                <div key={rule.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p
                      className={`text-sm font-semibold truncate ${
                        rule.enabled
                          ? 'text-[#1C1917] dark:text-[#F5F1EA]'
                          : 'text-[#8C8275] dark:text-[#736A5F]'
                      }`}
                    >
                      {rule.name}
                    </p>
                    <p className="text-xs text-[#6B6257] dark:text-[#9A9083] font-mono tabular-nums mt-0.5">
                      {rule.time} · {formatRuleDays(rule.days)} · {formatActionLabel(rule)}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    disabled={busy}
                    onClick={() => void handleToggle(rule)}
                    className={`h-8 px-3 rounded-lg border text-xs font-semibold shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                      rule.enabled
                        ? 'border-amber-600/60 dark:border-amber-400/60 bg-amber-600 dark:bg-amber-500 text-white dark:text-[#141210]'
                        : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-[#6B6257] dark:text-[#9A9083]'
                    }`}
                  >
                    {busy ? '...' : rule.enabled ? 'On' : 'Off'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
