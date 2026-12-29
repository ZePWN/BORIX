import type {
  PlaybackState,
  ScheduleActionType,
  ScheduleNextEvent,
  ScheduleRule,
  ScheduleStatus,
} from '../src/shared/types.ts';
import { getServerSystemTimezone, store } from './store.ts';

export interface ScheduleExecutors {
  playStation: (stationId: string) => Promise<void>;
  playPlaylist: (options: {
    uri: string;
    name?: string;
    coverUrl?: string;
    shuffle?: boolean;
  }) => Promise<void>;
  stopAll: () => Promise<void>;
  setVolume: (volume: number, muted?: boolean, syncExternal?: boolean) => void;
  getPlaybackState: () => PlaybackState;
  broadcast: (eventName: string, payload: unknown) => void;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const FADE_DURATION_MS = 10_000;
const FADE_STEPS = 20;
const FADE_STEP_MS = Math.round(FADE_DURATION_MS / FADE_STEPS);

export interface ZonedDateParts {
  dateKey: string;
  time: string;
  dayOfWeek: number;
  minutesSinceMidnight: number;
}

export function getZonedDateParts(now: Date, timeZone: string): ZonedDateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  let year = '1970';
  let month = '01';
  let day = '01';
  let weekday = 'Sun';
  let hour = '00';
  let minute = '00';

  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'weekday') weekday = part.value;
    else if (part.type === 'hour') hour = part.value === '24' ? '00' : part.value;
    else if (part.type === 'minute') minute = part.value;
  }

  const hh = hour.padStart(2, '0');
  const mm = minute.padStart(2, '0');
  const hourNum = Number.parseInt(hh, 10) || 0;
  const minNum = Number.parseInt(mm, 10) || 0;

  return {
    dateKey: `${year}-${month}-${day}`,
    time: `${hh}:${mm}`,
    dayOfWeek: WEEKDAY_INDEX[weekday] ?? 0,
    minutesSinceMidnight: hourNum * 60 + minNum,
  };
}

function parseTimeToMinutes(time: string): number {
  const [hStr, mStr] = time.split(':');
  const h = Number.parseInt(hStr ?? '0', 10);
  const m = Number.parseInt(mStr ?? '0', 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function computeNextEvent(
  rules: ScheduleRule[],
  timeZone: string,
  now = new Date(),
  filterAction?: ScheduleActionType
): ScheduleNextEvent | null {
  const candidates = rules.filter(
    (r) => r.enabled && r.days.length > 0 && (!filterAction || r.action === filterAction)
  );
  if (candidates.length === 0) return null;

  const current = getZonedDateParts(now, timeZone);

  for (let offsetDays = 0; offsetDays <= 7; offsetDays += 1) {
    const targetDay = (current.dayOfWeek + offsetDays) % 7;
    const dayMatches = candidates
      .filter((r) => r.days.includes(targetDay))
      .filter((r) => {
        if (offsetDays === 0) {
          return parseTimeToMinutes(r.time) > current.minutesSinceMidnight;
        }
        return true;
      })
      .sort((a, b) => parseTimeToMinutes(a.time) - parseTimeToMinutes(b.time));

    if (dayMatches.length > 0) {
      const next = dayMatches[0];
      const dayLabel =
        offsetDays === 0 ? 'Today' : offsetDays === 1 ? 'Tomorrow' : WEEKDAY_SHORT[targetDay];
      return {
        ruleId: next.id,
        ruleName: next.name,
        action: next.action,
        dayLabel,
        time: next.time,
        localTimeLabel: `${dayLabel} at ${next.time}`,
      };
    }
  }

  return null;
}

export class ScheduleEngine {
  private executors: ScheduleExecutors | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;
  private fadeOutActive = false;
  private fadeOutSecondsLeft = 0;
  private preFadeVolume: number | null = null;
  private preFadeMuted = false;
  private fadeGeneration = 0;
  private lastError: string | null = null;
  private lastExecutedLabel: string | null = null;

  public configure(executors: ScheduleExecutors): void {
    this.executors = executors;
  }

  public getStatus(): ScheduleStatus {
    const config = store.getScheduleConfig();
    const rules = store.getScheduleRules();
    const serverTimezone = getServerSystemTimezone();
    const activeTimezone = config.timezone || serverTimezone;
    const now = new Date();

    return {
      powerOffLocked: config.powerOffLocked,
      lockedRuleName: config.lockedRuleName,
      fadeOutActive: this.fadeOutActive,
      fadeOutSecondsLeft: this.fadeOutSecondsLeft,
      activeTimezone,
      serverTimezone,
      defaultOnSource: config.defaultOnSource,
      nextEvent: computeNextEvent(rules, activeTimezone, now),
      nextTurnOn: computeNextEvent(rules, activeTimezone, now, 'turn_on'),
      lastError: this.lastError,
      lastExecutedLabel: this.lastExecutedLabel,
    };
  }

  public broadcastStatus(): void {
    this.executors?.broadcast('scheduleStatus', this.getStatus());
  }

  public broadcastSchedules(): void {
    this.executors?.broadcast('schedules', store.getScheduleRules());
  }

  public start(): void {
    if (this.tickTimer) return;
    // Check immediately and then every 15 seconds so minute boundaries fire promptly
    this.tick();
    this.tickTimer = setInterval(() => {
      this.tick();
    }, 15_000);
    this.tickTimer.unref?.();
  }

  public stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.cancelFadeOut(false);
  }

  private tick(): void {
    if (!this.executors) return;
    const config = store.getScheduleConfig();
    const timeZone = config.timezone || getServerSystemTimezone();
    const parts = getZonedDateParts(new Date(), timeZone);
    const triggerKey = `${parts.dateKey} ${parts.time}`;

    const rules = store.getScheduleRules();
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (!rule.days.includes(parts.dayOfWeek)) continue;
      if (rule.time !== parts.time) continue;
      if (rule.lastTriggeredKey === triggerKey) continue;

      // Mark before executing so a long fade or async failure cannot double-fire in the same minute
      store.markScheduleRuleTriggered(rule.id, triggerKey);
      this.broadcastSchedules();
      void this.executeRule(rule, { manualTest: false });
    }
  }

  public cancelFadeOut(restoreVolume = true): void {
    this.fadeGeneration += 1;
    if (this.fadeTimer) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
    const wasActive = this.fadeOutActive;
    const restoreVol = this.preFadeVolume;
    const restoreMuted = this.preFadeMuted;
    this.fadeOutActive = false;
    this.fadeOutSecondsLeft = 0;
    this.preFadeVolume = null;
    this.preFadeMuted = false;

    if (wasActive && restoreVolume && restoreVol !== null && this.executors) {
      this.executors.setVolume(restoreVol, restoreMuted, true);
    }
  }

  public async startFadeOutAndLockOff(ruleName: string): Promise<void> {
    if (!this.executors) return;
    const executors = this.executors;

    // Cancel any existing fade before starting a fresh 10-second fade-out
    this.cancelFadeOut(false);
    const generation = ++this.fadeGeneration;

    const currentState = executors.getPlaybackState();
    const settings = store.getSettings();
    const startingVolume = currentState.muted ? 0 : currentState.volume;
    const restoreVolume =
      currentState.volume > 0 ? currentState.volume : Math.max(10, settings.defaultVolume);

    this.preFadeVolume = restoreVolume;
    this.preFadeMuted = currentState.muted;
    this.fadeOutActive = true;
    this.fadeOutSecondsLeft = Math.ceil(FADE_DURATION_MS / 1000);
    this.lastError = null;
    this.lastExecutedLabel = `Fading out (${ruleName})`;
    this.broadcastStatus();

    const finishShutoff = async () => {
      if (this.fadeGeneration !== generation) return;
      if (this.fadeTimer) {
        clearInterval(this.fadeTimer);
        this.fadeTimer = null;
      }

      const targetRestoreVol = this.preFadeVolume ?? restoreVolume;
      const targetRestoreMuted = this.preFadeMuted;
      this.fadeOutActive = false;
      this.fadeOutSecondsLeft = 0;
      this.preFadeVolume = null;
      this.preFadeMuted = false;

      try {
        await executors.stopAll();
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'Failed to stop playback during shutoff.';
      }

      // Restore the pre-fade listening volume silently so the next Turn On starts cleanly
      executors.setVolume(targetRestoreVol, targetRestoreMuted, false);
      store.setSchedulePowerLock(true, ruleName);
      this.lastExecutedLabel = `Turned off (${ruleName})`;
      this.broadcastStatus();
    };

    // If playback is already stopped or at 0%, still show brief clean completion or immediate stop
    if (currentState.status === 'stopped' || startingVolume <= 0) {
      await finishShutoff();
      return;
    }

    let step = 0;
    let lastBroadcastSec = this.fadeOutSecondsLeft;

    this.fadeTimer = setInterval(() => {
      if (this.fadeGeneration !== generation) {
        if (this.fadeTimer) {
          clearInterval(this.fadeTimer);
          this.fadeTimer = null;
        }
        return;
      }

      step += 1;
      const remainingSteps = Math.max(0, FADE_STEPS - step);
      const ratio = remainingSteps / FADE_STEPS;
      const nextVolume = Math.round(startingVolume * ratio);
      const nextSecondsLeft = Math.max(0, Math.ceil((remainingSteps * FADE_STEP_MS) / 1000));

      // Push hardware & Spotify volume smoothly down to zero (sync external every other step to stay friendly to Web API)
      const syncExternal = step % 2 === 0 || remainingSteps === 0;
      executors.setVolume(nextVolume, false, syncExternal);

      if (nextSecondsLeft !== lastBroadcastSec) {
        lastBroadcastSec = nextSecondsLeft;
        this.fadeOutSecondsLeft = nextSecondsLeft;
        this.broadcastStatus();
      }

      if (step >= FADE_STEPS) {
        void finishShutoff();
      }
    }, FADE_STEP_MS);
    this.fadeTimer.unref?.();
  }

  public async turnOnAndUnlock(options: {
    label: string;
    playDefaultSource?: boolean;
  }): Promise<void> {
    if (!this.executors) return;
    const executors = this.executors;

    this.cancelFadeOut(true);
    store.setSchedulePowerLock(false, null);
    this.lastError = null;
    this.lastExecutedLabel = `Turned on (${options.label})`;
    this.broadcastStatus();

    if (options.playDefaultSource) {
      await this.playDefaultOnSource();
    }
  }

  private async playDefaultOnSource(): Promise<void> {
    if (!this.executors) return;
    const { defaultOnSource } = store.getScheduleConfig();
    if (defaultOnSource.type === 'station' && defaultOnSource.stationId) {
      await this.executors.playStation(defaultOnSource.stationId);
    } else if (defaultOnSource.type === 'playlist' && defaultOnSource.playlistUri) {
      await this.executors.playPlaylist({
        uri: defaultOnSource.playlistUri,
        name: defaultOnSource.playlistName,
        coverUrl: defaultOnSource.playlistCoverUrl,
        shuffle: defaultOnSource.shuffle,
      });
    }
  }

  public async executeRule(
    rule: ScheduleRule,
    options: { manualTest?: boolean } = {}
  ): Promise<{ ok: boolean; error?: string }> {
    if (!this.executors) {
      return { ok: false, error: 'Schedule engine is not initialized.' };
    }
    const executors = this.executors;
    const config = store.getScheduleConfig();

    try {
      if (rule.action === 'turn_off') {
        await this.startFadeOutAndLockOff(rule.name);
        return { ok: true };
      }

      if (rule.action === 'turn_on') {
        this.cancelFadeOut(true);
        store.setSchedulePowerLock(false, null);
        this.lastError = null;

        const useDefault = rule.useDefaultOnSource !== false;
        if (useDefault) {
          await this.playDefaultOnSource();
        } else if (rule.stationId) {
          await executors.playStation(rule.stationId);
        } else if (rule.playlistUri) {
          await executors.playPlaylist({
            uri: rule.playlistUri,
            name: rule.playlistName,
            coverUrl: rule.playlistCoverUrl,
            shuffle: rule.shuffle,
          });
        }

        this.lastExecutedLabel = `Turned on (${rule.name})`;
        this.broadcastStatus();
        return { ok: true };
      }

      // Non-power actions do not override Scheduled Off unless explicitly run manually by Admin
      if (config.powerOffLocked && !options.manualTest) {
        return { ok: true };
      }

      if (rule.action === 'set_volume') {
        const settings = store.getSettings();
        const rawVol = typeof rule.targetVolume === 'number' ? rule.targetVolume : settings.defaultVolume;
        const clamped = Math.max(0, Math.min(settings.maxVolume, Math.round(rawVol)));
        executors.setVolume(clamped, false, true);
        this.lastError = null;
        this.lastExecutedLabel = `Volume ${clamped}% (${rule.name})`;
        this.broadcastStatus();
        return { ok: true };
      }

      if (rule.action === 'play_station') {
        if (!rule.stationId) {
          throw new Error('No station selected for this schedule rule.');
        }
        await executors.playStation(rule.stationId);
        this.lastError = null;
        this.lastExecutedLabel = `Station started (${rule.name})`;
        this.broadcastStatus();
        return { ok: true };
      }

      if (rule.action === 'play_playlist') {
        if (!rule.playlistUri) {
          throw new Error('No Spotify playlist selected for this schedule rule.');
        }
        await executors.playPlaylist({
          uri: rule.playlistUri,
          name: rule.playlistName,
          coverUrl: rule.playlistCoverUrl,
          shuffle: rule.shuffle,
        });
        this.lastError = null;
        this.lastExecutedLabel = `Playlist started (${rule.name})`;
        this.broadcastStatus();
        return { ok: true };
      }

      return { ok: false, error: 'Unsupported schedule action.' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Schedule execution failed.';
      this.lastError = `${rule.name}: ${msg}`;
      this.broadcastStatus();
      return { ok: false, error: msg };
    }
  }
}

export const scheduleEngine = new ScheduleEngine();
