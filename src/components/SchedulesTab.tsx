import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Edit3,
  Play,
  Plus,
  Power,
  PowerOff,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AudioSettings,
  ScheduleActionType,
  ScheduleDefaultOnSource,
  ScheduleRule,
  ScheduleStatus,
  SpotifyPlaylistPreset,
  Station,
} from '../shared/types';
import { borixApi } from '../lib/api';

interface SchedulesTabProps {
  adminToken: string | null;
  stations: Station[];
  spotifyPlaylists: SpotifyPlaylistPreset[];
  settings: AudioSettings;
  schedules: ScheduleRule[];
  scheduleStatus: ScheduleStatus;
  onSchedulesUpdated: (rules: ScheduleRule[]) => void;
  onScheduleStatusUpdated: (status: ScheduleStatus) => void;
  onAdminTurnOnOverride: (playDefaultSource: boolean) => void;
  onAdminFadeOff: () => void;
  onNotify: (message: string) => void;
}

const DAY_BUTTONS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
] as const;

const COMMON_TIMEZONES = [
  'Europe/Amsterdam',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Brussels',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Stockholm',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Australia/Sydney',
  'Pacific/Auckland',
  'UTC',
] as const;

function formatDaysLabel(days: number[]): string {
  const sorted = Array.from(new Set(days)).sort((a, b) => a - b);
  if (sorted.length === 7) return 'Every day';
  const key = sorted.join(',');
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '0,6') return 'Weekends';
  const shortMap: Record<number, string> = {
    0: 'Sun',
    1: 'Mon',
    2: 'Tue',
    3: 'Wed',
    4: 'Thu',
    5: 'Fri',
    6: 'Sat',
  };
  const displayOrder = [1, 2, 3, 4, 5, 6, 0];
  return displayOrder
    .filter((d) => sorted.includes(d))
    .map((d) => shortMap[d])
    .join(', ');
}

function formatCurrentTimeInZone(timeZone: string, nowMs: number): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(nowMs));
  } catch {
    return '--:--';
  }
}

interface RuleDraft {
  name: string;
  enabled: boolean;
  time: string;
  days: number[];
  action: ScheduleActionType;
  targetVolume: number;
  stationId: string;
  playlistUri: string;
  playlistName: string;
  playlistCoverUrl: string;
  shuffle: boolean;
  useDefaultOnSource: boolean;
  turnOnSourceMode: 'station' | 'playlist' | 'none';
}

function buildEmptyDraft(
  stations: Station[],
  playlists: SpotifyPlaylistPreset[],
  defaultVolume: number
): RuleDraft {
  return {
    name: '',
    enabled: true,
    time: '08:00',
    days: [1, 2, 3, 4, 5],
    action: 'turn_on',
    targetVolume: defaultVolume,
    stationId: stations[0]?.id || '',
    playlistUri: playlists[0]?.uri || '',
    playlistName: playlists[0]?.name || '',
    playlistCoverUrl: playlists[0]?.coverUrl || '',
    shuffle: true,
    useDefaultOnSource: true,
    turnOnSourceMode: stations[0] ? 'station' : playlists[0] ? 'playlist' : 'none',
  };
}

export const SchedulesTab: React.FC<SchedulesTabProps> = ({
  adminToken,
  stations,
  spotifyPlaylists,
  settings,
  schedules,
  scheduleStatus,
  onSchedulesUpdated,
  onScheduleStatusUpdated,
  onAdminTurnOnOverride,
  onAdminFadeOff,
  onNotify,
}) => {
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [loadingConfig, setLoadingConfig] = useState(false);

  // Timezone & Default Turn-On draft
  const [draftTimezone, setDraftTimezone] = useState(scheduleStatus.activeTimezone);
  const [customTimezone, setCustomTimezone] = useState('');
  const [defaultOnType, setDefaultOnType] = useState<'none' | 'station' | 'playlist'>(
    scheduleStatus.defaultOnSource.type
  );
  const [defaultOnStationId, setDefaultOnStationId] = useState(
    scheduleStatus.defaultOnSource.stationId || stations[0]?.id || ''
  );
  const [defaultOnPlaylistUri, setDefaultOnPlaylistUri] = useState(
    scheduleStatus.defaultOnSource.playlistUri || spotifyPlaylists[0]?.uri || ''
  );
  const [defaultOnShuffle, setDefaultOnShuffle] = useState(
    Boolean(scheduleStatus.defaultOnSource.shuffle)
  );
  const [configBusy, setConfigBusy] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  // Rule form state
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RuleDraft>(() =>
    buildEmptyDraft(stations, spotifyPlaylists, settings.defaultVolume)
  );
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [runningRuleId, setRunningRuleId] = useState<string | null>(null);

  // Refresh displayed clock every 15 seconds
  useEffect(() => {
    const id = setInterval(() => setClockNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // Load fresh schedules & config whenever tab mounts with Admin token
  useEffect(() => {
    if (!adminToken) return;
    let active = true;
    setLoadingConfig(true);
    borixApi
      .getSchedules(adminToken)
      .then((res) => {
        if (!active) return;
        onSchedulesUpdated(res.rules);
        onScheduleStatusUpdated(res.status);
        setDraftTimezone(res.config.timezone);
        setDefaultOnType(res.config.defaultOnSource.type);
        if (res.config.defaultOnSource.stationId) {
          setDefaultOnStationId(res.config.defaultOnSource.stationId);
        }
        if (res.config.defaultOnSource.playlistUri) {
          setDefaultOnPlaylistUri(res.config.defaultOnSource.playlistUri);
        }
        setDefaultOnShuffle(Boolean(res.config.defaultOnSource.shuffle));
      })
      .catch(() => {
        // Keep current props if offline
      })
      .finally(() => {
        if (active) setLoadingConfig(false);
      });
    return () => {
      active = false;
    };
    // Intentionally fetch on mount / token change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminToken]);

  const timezoneOptions = useMemo(() => {
    const set = new Set<string>([scheduleStatus.serverTimezone, ...COMMON_TIMEZONES]);
    if (scheduleStatus.activeTimezone) set.add(scheduleStatus.activeTimezone);
    return Array.from(set).filter(Boolean);
  }, [scheduleStatus.activeTimezone, scheduleStatus.serverTimezone]);

  const isCustomTzSelected = draftTimezone === '__custom__';
  const activeClockLabel = formatCurrentTimeInZone(scheduleStatus.activeTimezone, clockNow);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setConfigError(null);

    const resolvedTz = isCustomTzSelected ? customTimezone.trim() : draftTimezone.trim();
    if (!resolvedTz) {
      setConfigError('Please choose or enter an IANA timezone.');
      return;
    }

    let defaultOnSource: ScheduleDefaultOnSource = { type: 'none' };
    if (defaultOnType === 'station') {
      if (!defaultOnStationId) {
        setConfigError('Please select a default radio station.');
        return;
      }
      defaultOnSource = { type: 'station', stationId: defaultOnStationId };
    } else if (defaultOnType === 'playlist') {
      const uri = defaultOnPlaylistUri.trim();
      if (!uri) {
        setConfigError('Please choose a Spotify playlist or enter its URI.');
        return;
      }
      const match = spotifyPlaylists.find((p) => p.uri === uri);
      defaultOnSource = {
        type: 'playlist',
        playlistUri: uri,
        playlistName: match?.name,
        playlistCoverUrl: match?.coverUrl,
        shuffle: defaultOnShuffle,
      };
    }

    setConfigBusy(true);
    try {
      const res = await borixApi.updateScheduleConfig({ timezone: resolvedTz, defaultOnSource }, adminToken);
      onScheduleStatusUpdated(res.status);
      setDraftTimezone(res.config.timezone);
      setCustomTimezone('');
      onNotify('Schedule clock and Turn-On settings saved.');
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Could not save schedule settings.');
    } finally {
      setConfigBusy(false);
    }
  };

  const openNewRule = () => {
    setEditingId(null);
    setFormError(null);
    setDraft(buildEmptyDraft(stations, spotifyPlaylists, settings.defaultVolume));
    setShowForm(true);
  };

  const openEditRule = (rule: ScheduleRule) => {
    setEditingId(rule.id);
    setFormError(null);
    const turnOnMode: 'station' | 'playlist' | 'none' = rule.stationId
      ? 'station'
      : rule.playlistUri
        ? 'playlist'
        : 'none';
    setDraft({
      name: rule.name,
      enabled: rule.enabled,
      time: rule.time,
      days: rule.days.slice(),
      action: rule.action,
      targetVolume:
        typeof rule.targetVolume === 'number' ? rule.targetVolume : settings.defaultVolume,
      stationId: rule.stationId || stations[0]?.id || '',
      playlistUri: rule.playlistUri || spotifyPlaylists[0]?.uri || '',
      playlistName: rule.playlistName || spotifyPlaylists[0]?.name || '',
      playlistCoverUrl: rule.playlistCoverUrl || spotifyPlaylists[0]?.coverUrl || '',
      shuffle: rule.shuffle !== undefined ? rule.shuffle : true,
      useDefaultOnSource: rule.useDefaultOnSource !== false,
      turnOnSourceMode: turnOnMode,
    });
    setShowForm(true);
  };

  const toggleDraftDay = (day: number) => {
    setDraft((prev) => {
      const exists = prev.days.includes(day);
      const nextDays = exists ? prev.days.filter((d) => d !== day) : [...prev.days, day];
      return { ...prev, days: nextDays.sort((a, b) => a - b) };
    });
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setFormError(null);

    if (!draft.name.trim()) {
      setFormError('Enter a name for this schedule.');
      return;
    }
    if (draft.days.length === 0) {
      setFormError('Select at least one day of the week.');
      return;
    }

    const matchedPlaylist = spotifyPlaylists.find((p) => p.uri === draft.playlistUri.trim());

    const payload: {
      name: string;
      enabled: boolean;
      days: number[];
      time: string;
      action: ScheduleActionType;
      targetVolume?: number;
      stationId?: string;
      playlistUri?: string;
      playlistName?: string;
      playlistCoverUrl?: string;
      shuffle?: boolean;
      useDefaultOnSource?: boolean;
    } = {
      name: draft.name.trim(),
      enabled: draft.enabled,
      days: draft.days,
      time: draft.time,
      action: draft.action,
    };

    if (draft.action === 'set_volume') {
      payload.targetVolume = Math.max(0, Math.min(settings.maxVolume, Math.round(draft.targetVolume)));
    } else if (draft.action === 'play_station') {
      if (!draft.stationId) {
        setFormError('Select a radio station.');
        return;
      }
      payload.stationId = draft.stationId;
    } else if (draft.action === 'play_playlist') {
      if (!draft.playlistUri.trim()) {
        setFormError('Select a Spotify playlist or enter a URI.');
        return;
      }
      payload.playlistUri = draft.playlistUri.trim();
      payload.playlistName = matchedPlaylist?.name || draft.playlistName.trim() || undefined;
      payload.playlistCoverUrl = matchedPlaylist?.coverUrl || draft.playlistCoverUrl || undefined;
      payload.shuffle = draft.shuffle;
    } else if (draft.action === 'turn_on') {
      payload.useDefaultOnSource = draft.useDefaultOnSource;
      if (!draft.useDefaultOnSource) {
        if (draft.turnOnSourceMode === 'station' && draft.stationId) {
          payload.stationId = draft.stationId;
        } else if (draft.turnOnSourceMode === 'playlist' && draft.playlistUri.trim()) {
          payload.playlistUri = draft.playlistUri.trim();
          payload.playlistName = matchedPlaylist?.name || draft.playlistName.trim() || undefined;
          payload.playlistCoverUrl = matchedPlaylist?.coverUrl || draft.playlistCoverUrl || undefined;
          payload.shuffle = draft.shuffle;
        }
      }
    }

    setFormBusy(true);
    try {
      const res = editingId
        ? await borixApi.updateSchedule(editingId, payload, adminToken)
        : await borixApi.createSchedule(payload, adminToken);
      onSchedulesUpdated(res.rules);
      onScheduleStatusUpdated(res.status);
      setShowForm(false);
      setEditingId(null);
      onNotify(editingId ? 'Schedule rule updated.' : 'Schedule rule added.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save schedule rule.');
    } finally {
      setFormBusy(false);
    }
  };

  const handleToggleEnabled = async (rule: ScheduleRule) => {
    if (!adminToken) return;
    try {
      const res = await borixApi.updateSchedule(rule.id, { enabled: !rule.enabled }, adminToken);
      onSchedulesUpdated(res.rules);
      onScheduleStatusUpdated(res.status);
      onNotify(`"${rule.name}" ${rule.enabled ? 'paused' : 'enabled'}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update schedule.');
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (!adminToken) return;
    try {
      const res = await borixApi.deleteSchedule(id, adminToken);
      onSchedulesUpdated(res.rules);
      onScheduleStatusUpdated(res.status);
      setConfirmDeleteId(null);
      onNotify('Schedule rule deleted.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete schedule.');
    }
  };

  const handleRunRuleNow = async (rule: ScheduleRule) => {
    if (!adminToken) return;
    setRunningRuleId(rule.id);
    try {
      const res = await borixApi.runScheduleNow(rule.id, adminToken);
      onScheduleStatusUpdated(res.status);
      onNotify(`Ran "${rule.name}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not run schedule rule.');
    } finally {
      setRunningRuleId(null);
    }
  };

  const describeRuleAction = (rule: ScheduleRule): string => {
    switch (rule.action) {
      case 'turn_off':
        return 'Turn Off (10s fade-out, Admin override only)';
      case 'turn_on': {
        if (rule.useDefaultOnSource !== false) {
          return 'Turn On · Use default Turn-On source';
        }
        if (rule.stationId) {
          const st = stations.find((s) => s.id === rule.stationId);
          return `Turn On · Play ${st?.name || 'Station'}`;
        }
        if (rule.playlistUri) {
          return `Turn On · Play ${rule.playlistName || 'Spotify Playlist'}${rule.shuffle ? ' (Shuffle)' : ''}`;
        }
        return 'Turn On · Unlock (stay idle)';
      }
      case 'set_volume':
        return `Set Volume to ${rule.targetVolume ?? settings.defaultVolume}%`;
      case 'play_station': {
        const st = stations.find((s) => s.id === rule.stationId);
        return `Play Radio · ${st?.name || 'Station'}`;
      }
      case 'play_playlist':
        return `Play Spotify · ${rule.playlistName || 'Playlist'}${rule.shuffle ? ' (Shuffle)' : ''}`;
      default:
        return rule.action;
    }
  };

  const stationSelectOptions = stations.map((s) => (
    <option key={s.id} value={s.id}>
      {s.frequency} · {s.name}
    </option>
  ));

  return (
    <div className="space-y-6">
      {/* Power State & Clock Configuration */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Power &amp; Schedule Clock
              </h2>
            </div>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
              {scheduleStatus.fadeOutActive ? (
                <span className="font-semibold text-amber-700 dark:text-amber-400 font-mono tabular-nums">
                  Fading out for shutoff ({scheduleStatus.fadeOutSecondsLeft}s left)...
                </span>
              ) : scheduleStatus.powerOffLocked ? (
                <span className="font-semibold text-red-700 dark:text-red-400">
                  Turned off by schedule ({scheduleStatus.lockedRuleName || 'Scheduled Off'}) · Admin override only
                </span>
              ) : (
                <span>
                  <span className="font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                    On · Staff unlocked
                  </span>
                  {scheduleStatus.nextEvent ? (
                    <> · Next: {scheduleStatus.nextEvent.ruleName} ({scheduleStatus.nextEvent.localTimeLabel})</>
                  ) : (
                    <> · No upcoming rules enabled</>
                  )}
                </span>
              )}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-[#7C7265] dark:text-[#8E8477]">
              Clock: {activeClockLabel} ({scheduleStatus.activeTimezone})
              {scheduleStatus.lastExecutedLabel ? ` · Last: ${scheduleStatus.lastExecutedLabel}` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {scheduleStatus.powerOffLocked || scheduleStatus.fadeOutActive ? (
              <>
                <button
                  type="button"
                  onClick={() => onAdminTurnOnOverride(false)}
                  className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>Turn On &amp; Unlock</span>
                </button>
                {scheduleStatus.defaultOnSource.type !== 'none' && (
                  <button
                    type="button"
                    onClick={() => onAdminTurnOnOverride(true)}
                    className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Turn On + Default Source
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={onAdminFadeOff}
                className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-red-500/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <PowerOff className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                <span>Fade Off Now (10s)</span>
              </button>
            )}
          </div>
        </div>

        {scheduleStatus.lastError && (
          <p className="text-xs font-medium text-red-700 dark:text-red-400">
            Last schedule error: {scheduleStatus.lastError}
          </p>
        )}

        <form onSubmit={handleSaveConfig} className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-4 space-y-1.5">
            <label
              htmlFor="borix-schedule-tz"
              className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
            >
              Schedule Timezone (default: Pi time)
            </label>
            <select
              id="borix-schedule-tz"
              value={draftTimezone}
              onChange={(e) => setDraftTimezone(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz === scheduleStatus.serverTimezone ? `${tz} (Pi default)` : tz}
                </option>
              ))}
              <option value="__custom__">Custom IANA timezone...</option>
            </select>
            {isCustomTzSelected && (
              <input
                type="text"
                value={customTimezone}
                onChange={(e) => setCustomTimezone(e.target.value)}
                placeholder="e.g. Europe/Zurich"
                className="w-full h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-mono text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
              />
            )}
          </div>

          <div className="md:col-span-3 space-y-1.5">
            <label
              htmlFor="borix-default-on-type"
              className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
            >
              Default Turn-On Source
            </label>
            <select
              id="borix-default-on-type"
              value={defaultOnType}
              onChange={(e) => setDefaultOnType(e.target.value as 'none' | 'station' | 'playlist')}
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
            >
              <option value="none">Unlock only (stay idle)</option>
              <option value="station">Play radio station</option>
              <option value="playlist">Play Spotify playlist</option>
            </select>
          </div>

          <div className="md:col-span-3 space-y-1.5">
            {defaultOnType === 'station' && (
              <>
                <label
                  htmlFor="borix-default-on-station"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                >
                  Station
                </label>
                <select
                  id="borix-default-on-station"
                  value={defaultOnStationId}
                  onChange={(e) => setDefaultOnStationId(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                >
                  {stationSelectOptions}
                </select>
              </>
            )}
            {defaultOnType === 'playlist' && (
              <>
                <label
                  htmlFor="borix-default-on-playlist"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                >
                  Playlist
                </label>
                <select
                  id="borix-default-on-playlist"
                  value={defaultOnPlaylistUri}
                  onChange={(e) => setDefaultOnPlaylistUri(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                >
                  {spotifyPlaylists.length === 0 ? (
                    <option value="">No saved Spotify playlists</option>
                  ) : (
                    spotifyPlaylists.map((p) => (
                      <option key={p.id} value={p.uri}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5E564C] dark:text-[#A1978A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={defaultOnShuffle}
                    onChange={(e) => setDefaultOnShuffle(e.target.checked)}
                    className="accent-amber-600 dark:accent-amber-400"
                  />
                  <span>Shuffle on start</span>
                </label>
              </>
            )}
          </div>

          <div className="md:col-span-2 flex md:justify-end">
            <button
              type="submit"
              disabled={configBusy}
              className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{configBusy ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>

          {configError && (
            <p className="md:col-span-12 text-xs font-medium text-red-700 dark:text-red-400">
              {configError}
            </p>
          )}
        </form>
      </section>

      {/* Add / Edit Rule Form */}
      {showForm && (
        <section className="rounded-xl border border-amber-600/40 dark:border-amber-400/35 bg-white dark:bg-[#1C1916] p-6 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
              {editingId ? 'Edit Schedule Rule' : 'Add Schedule Rule'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
              }}
              aria-label="Close schedule form"
              className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSaveRule} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
              <div className="sm:col-span-5 space-y-1.5">
                <label
                  htmlFor="borix-rule-name"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                >
                  Rule Name
                </label>
                <input
                  id="borix-rule-name"
                  type="text"
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. Morning Opening"
                  className="w-full h-10 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              <div className="sm:col-span-3 space-y-1.5">
                <label
                  htmlFor="borix-rule-time"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                >
                  Time (24h)
                </label>
                <input
                  id="borix-rule-time"
                  type="time"
                  required
                  value={draft.time}
                  onChange={(e) => setDraft((p) => ({ ...p, time: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>

              <div className="sm:col-span-4 space-y-1.5">
                <label
                  htmlFor="borix-rule-action"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                >
                  Action
                </label>
                <select
                  id="borix-rule-action"
                  value={draft.action}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, action: e.target.value as ScheduleActionType }))
                  }
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                >
                  <option value="turn_on">Turn On (unlock staff controls)</option>
                  <option value="turn_off">Turn Off (10s fade-out &amp; Admin lock)</option>
                  <option value="set_volume">Set Volume</option>
                  <option value="play_station">Play Radio Station</option>
                  <option value="play_playlist">Play Spotify Playlist</option>
                </select>
              </div>
            </div>

            {/* Day selector */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]">
                  Days of Week
                </span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, days: [0, 1, 2, 3, 4, 5, 6] }))}
                    className="text-[#6B6257] dark:text-[#A1978A] hover:text-amber-700 dark:hover:text-amber-400 cursor-pointer"
                  >
                    Every day
                  </button>
                  <span aria-hidden="true" className="text-[#D4CBB9] dark:text-[#3A332B]">·</span>
                  <button
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, days: [1, 2, 3, 4, 5] }))}
                    className="text-[#6B6257] dark:text-[#A1978A] hover:text-amber-700 dark:hover:text-amber-400 cursor-pointer"
                  >
                    Weekdays
                  </button>
                  <span aria-hidden="true" className="text-[#D4CBB9] dark:text-[#3A332B]">·</span>
                  <button
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, days: [0, 6] }))}
                    className="text-[#6B6257] dark:text-[#A1978A] hover:text-amber-700 dark:hover:text-amber-400 cursor-pointer"
                  >
                    Weekends
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
                {DAY_BUTTONS.map(({ day, label }) => {
                  const selected = draft.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => toggleDraftDay(day)}
                      className={`h-10 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                        selected
                          ? 'bg-amber-600 dark:bg-amber-500 border-amber-600 dark:border-amber-500 text-white dark:text-[#141210]'
                          : 'bg-[#F7F4EE] dark:bg-[#141210] border-[#DFD8CA] dark:border-[#322C26] text-[#5E564C] dark:text-[#A1978A] hover:border-amber-600/50 dark:hover:border-amber-400/50'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Action-specific parameters */}
            {draft.action === 'set_volume' && (
              <div className="space-y-2 max-w-md">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="borix-rule-volume" className="font-medium text-[#5E564C] dark:text-[#B5ACA0]">
                    Target Volume (max {settings.maxVolume}%)
                  </label>
                  <span className="font-mono tabular-nums font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                    {draft.targetVolume}%
                  </span>
                </div>
                <input
                  id="borix-rule-volume"
                  type="range"
                  min={0}
                  max={settings.maxVolume}
                  value={draft.targetVolume}
                  onChange={(e) => setDraft((p) => ({ ...p, targetVolume: Number(e.target.value) }))}
                  className="w-full accent-amber-600 dark:accent-amber-400"
                />
              </div>
            )}

            {draft.action === 'play_station' && (
              <div className="space-y-1.5 max-w-md">
                <label
                  htmlFor="borix-rule-station"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                >
                  Radio Station
                </label>
                <select
                  id="borix-rule-station"
                  value={draft.stationId}
                  onChange={(e) => setDraft((p) => ({ ...p, stationId: e.target.value }))}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                >
                  {stationSelectOptions}
                </select>
              </div>
            )}

            {draft.action === 'play_playlist' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                <div className="space-y-1.5">
                  <label
                    htmlFor="borix-rule-playlist"
                    className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
                  >
                    Saved Spotify Playlist
                  </label>
                  <select
                    id="borix-rule-playlist"
                    value={draft.playlistUri}
                    onChange={(e) => {
                      const uri = e.target.value;
                      const match = spotifyPlaylists.find((p) => p.uri === uri);
                      setDraft((p) => ({
                        ...p,
                        playlistUri: uri,
                        playlistName: match?.name || p.playlistName,
                        playlistCoverUrl: match?.coverUrl || p.playlistCoverUrl,
                      }));
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  >
                    {spotifyPlaylists.length === 0 ? (
                      <option value="">No saved Spotify playlists</option>
                    ) : (
                      spotifyPlaylists.map((p) => (
                        <option key={p.id} value={p.uri}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <label className="h-10 inline-flex items-center gap-2 text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.shuffle}
                    onChange={(e) => setDraft((p) => ({ ...p, shuffle: e.target.checked }))}
                    className="accent-amber-600 dark:accent-amber-400"
                  />
                  <span>Turn on Shuffle when starting playlist</span>
                </label>
              </div>
            )}

            {draft.action === 'turn_on' && (
              <div className="space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.useDefaultOnSource}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, useDefaultOnSource: e.target.checked }))
                    }
                    className="accent-amber-600 dark:accent-amber-400"
                  />
                  <span>Use default Turn-On source configured above</span>
                </label>
                {!draft.useDefaultOnSource && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <select
                      value={draft.turnOnSourceMode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          turnOnSourceMode: e.target.value as 'none' | 'station' | 'playlist',
                        }))
                      }
                      className="h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                    >
                      <option value="none">Unlock only (stay idle)</option>
                      <option value="station">Play specific radio station</option>
                      <option value="playlist">Play specific Spotify playlist</option>
                    </select>
                    {draft.turnOnSourceMode === 'station' && (
                      <select
                        value={draft.stationId}
                        onChange={(e) => setDraft((p) => ({ ...p, stationId: e.target.value }))}
                        className="h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                      >
                        {stationSelectOptions}
                      </select>
                    )}
                    {draft.turnOnSourceMode === 'playlist' && (
                      <select
                        value={draft.playlistUri}
                        onChange={(e) => {
                          const uri = e.target.value;
                          const match = spotifyPlaylists.find((p) => p.uri === uri);
                          setDraft((p) => ({
                            ...p,
                            playlistUri: uri,
                            playlistName: match?.name || p.playlistName,
                            playlistCoverUrl: match?.coverUrl || p.playlistCoverUrl,
                          }));
                        }}
                        className="h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                      >
                        {spotifyPlaylists.length === 0 ? (
                          <option value="">No saved Spotify playlists</option>
                        ) : (
                          spotifyPlaylists.map((p) => (
                            <option key={p.id} value={p.uri}>
                              {p.name}
                            </option>
                          ))
                        )}
                      </select>
                    )}
                  </div>
                )}
              </div>
            )}

            {draft.action === 'turn_off' && (
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                Smoothly fades volume down over 10 seconds, stops playback, and locks listener controls until the next scheduled Turn On or an Admin override.
              </p>
            )}

            {formError && (
              <p className="text-xs font-medium text-red-700 dark:text-red-400">{formError}</p>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingId(null);
                }}
                className="h-9 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={formBusy}
                className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {formBusy ? 'Saving...' : editingId ? 'Save Changes' : 'Create Schedule'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Rules List */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EAE4D8] dark:border-[#2A2520] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#1C1917] dark:text-[#F5F1EA]">
              Scheduled Rules
            </h2>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
              {loadingConfig
                ? 'Loading schedules...'
                : `${schedules.length} rule${schedules.length === 1 ? '' : 's'} configured`}
            </p>
          </div>
          <button
            type="button"
            onClick={openNewRule}
            className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Schedule</span>
          </button>
        </div>

        {schedules.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-sm font-medium text-[#1C1917] dark:text-[#F5F1EA]">
              No schedules yet
            </p>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
              Add rules to automate opening Turn On, closing 10-second fade-out shutoff, volume changes, or station and playlist switches.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#EAE4D8] dark:divide-[#2A2520]">
            {schedules.map((rule) => (
              <div
                key={rule.id}
                className={`px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-opacity ${
                  rule.enabled ? '' : 'opacity-60'
                }`}
              >
                <div className="flex items-start gap-4 min-w-0">
                  <div className="font-mono tabular-nums text-xl font-bold text-[#1C1917] dark:text-[#F5F1EA] shrink-0 w-16">
                    {rule.time}
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                        {rule.name}
                      </span>
                      <span className="text-[11px] font-mono text-[#6B6257] dark:text-[#9E9487]">
                        {formatDaysLabel(rule.days)}
                      </span>
                    </div>
                    <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                      {describeRuleAction(rule)}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleToggleEnabled(rule)}
                    className={`h-8 px-3 rounded-lg border text-xs font-medium whitespace-nowrap cursor-pointer ${
                      rule.enabled
                        ? 'border-amber-600/40 dark:border-amber-400/40 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                        : 'border-[#DFD8CA] dark:border-[#322C26] text-[#6B6257] dark:text-[#9E9487]'
                    }`}
                  >
                    {rule.enabled ? 'Enabled' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    disabled={runningRuleId === rule.id}
                    onClick={() => void handleRunRuleNow(rule)}
                    title="Run this rule now"
                    className="h-8 px-2.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center gap-1 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    <span>{runningRuleId === rule.id ? 'Running...' : 'Run Now'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditRule(rule)}
                    aria-label={`Edit ${rule.name}`}
                    className="h-8 w-8 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] flex items-center justify-center text-[#5E564C] dark:text-[#A1978A] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  {confirmDeleteId === rule.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDeleteRule(rule.id)}
                        className="h-8 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-8 px-2 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] text-xs text-[#6B6257] dark:text-[#A1978A] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(rule.id)}
                      aria-label={`Delete ${rule.name}`}
                      className="h-8 w-8 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] flex items-center justify-center text-[#6B6257] dark:text-[#A1978A] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
