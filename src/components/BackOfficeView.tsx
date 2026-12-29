import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Edit3,
  KeyRound,
  ListMusic,
  Lock,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminAuthStatus,
  AlsaDevice,
  AudioDriverMode,
  AudioSettings,
  OutputMode,
  ScheduleRule,
  ScheduleStatus,
  SpotifyOAuthStatus,
  SpotifyPlaylistPreset,
  Station,
  StreamQuality,
  UserPinRecord,
} from '../shared/types';
import { borixApi } from '../lib/api';
import { SecurityDevicesPanel } from './SecurityDevicesPanel';
import { SchedulesTab } from './SchedulesTab';

interface BackOfficeViewProps {
  auth: AdminAuthStatus;
  adminToken: string | null;
  stations: Station[];
  spotifyPlaylists: SpotifyPlaylistPreset[];
  spotifyOAuth: SpotifyOAuthStatus;
  settings: AudioSettings;
  initialTab?: 'stations' | 'spotify' | 'schedules' | 'hardware' | 'security';
  onAuthenticated: (token: string, nextAuth: AdminAuthStatus) => void;
  onAuthPolicyChanged: (patch: Partial<AdminAuthStatus>) => void;
  onLoggedOut: (nextAuth: AdminAuthStatus) => void;
  onStationsUpdated: (stations: Station[]) => void;
  onSpotifyPlaylistsUpdated: (playlists: SpotifyPlaylistPreset[]) => void;
  onSpotifyOAuthChanged: (next: SpotifyOAuthStatus) => void;
  onSettingsUpdated: (settings: AudioSettings) => void;
  schedules: ScheduleRule[];
  scheduleStatus: ScheduleStatus;
  onSchedulesUpdated: (rules: ScheduleRule[]) => void;
  onScheduleStatusUpdated: (status: ScheduleStatus) => void;
  onAdminTurnOnOverride: (playDefaultSource: boolean) => void;
  onAdminFadeOff: () => void;
  onTestPlayStation: (stationId: string) => void;
  onNotify: (message: string) => void;
}

interface StationFormState {
  name: string;
  frequency: string;
  streamUrl: string;
  flacStreamUrl: string;
  genre: string;
  description: string;
  homepageUrl: string;
  thumbnailUrl: string;
  rpChannel: string;
  favorite: boolean;
}

const EMPTY_FORM: StationFormState = {
  name: '',
  frequency: '104.5',
  streamUrl: '',
  flacStreamUrl: '',
  genre: '',
  description: '',
  homepageUrl: '',
  thumbnailUrl: '',
  rpChannel: '',
  favorite: false,
};

export const BackOfficeView: React.FC<BackOfficeViewProps> = ({
  auth,
  adminToken,
  stations,
  spotifyPlaylists,
  spotifyOAuth,
  settings,
  initialTab,
  onAuthenticated,
  onAuthPolicyChanged,
  onLoggedOut,
  onStationsUpdated,
  onSpotifyPlaylistsUpdated,
  onSpotifyOAuthChanged,
  onSettingsUpdated,
  schedules,
  scheduleStatus,
  onSchedulesUpdated,
  onScheduleStatusUpdated,
  onAdminTurnOnOverride,
  onAdminFadeOff,
  onTestPlayStation,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<
    'stations' | 'spotify' | 'schedules' | 'hardware' | 'security'
  >(initialTab || 'stations');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Auth gate inputs
  const [pinInput, setPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Station editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<StationFormState>(EMPTY_FORM);
  const [stationError, setStationError] = useState<string | null>(null);
  const [stationBusy, setStationBusy] = useState(false);

  // Hardware & settings state
  const [draftSettings, setDraftSettings] = useState<AudioSettings>(settings);
  const [alsaDevices, setAlsaDevices] = useState<AlsaDevice[]>([]);
  const [driverMode, setDriverMode] = useState<AudioDriverMode>('browser');
  const [activeAlsaDevice, setActiveAlsaDevice] = useState<string>('default');
  const [scanningDevices, setScanningDevices] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Change PIN form
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');
  const [pinChangeError, setPinChangeError] = useState<string | null>(null);
  const [pinChangeBusy, setPinChangeBusy] = useState(false);

  // User PINs (hide Back-Office)
  const [userPins, setUserPins] = useState<UserPinRecord[]>([]);
  const [newUserLabel, setNewUserLabel] = useState('');
  const [newUserPin, setNewUserPin] = useState('');
  const [userPinError, setUserPinError] = useState<string | null>(null);
  const [userPinBusy, setUserPinBusy] = useState(false);

  // Curated Spotify Soloist Playlist Presets
  const [presetName, setPresetName] = useState('');
  const [presetUri, setPresetUri] = useState('');
  const [presetDesc, setPresetDesc] = useState('');
  const [presetCoverUrl, setPresetCoverUrl] = useState('');
  const [presetFavorite, setPresetFavorite] = useState(true);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [presetBusy, setPresetBusy] = useState(false);

  // Permanent Spotify Account OAuth (Admin-only)
  const [spotifyConnecting, setSpotifyConnecting] = useState(false);
  const [spotifyDisconnecting, setSpotifyDisconnecting] = useState(false);
  const [spotifyOauthError, setSpotifyOauthError] = useState<string | null>(null);
  const spotifyPopupRef = useRef<Window | null>(null);
  const spotifyPollTimerRef = useRef<number | null>(null);

  const stopSpotifyPolling = useCallback(() => {
    if (spotifyPollTimerRef.current !== null) {
      window.clearInterval(spotifyPollTimerRef.current);
      spotifyPollTimerRef.current = null;
    }
  }, []);

  const refreshSpotifyOAuthStatus = useCallback(async () => {
    if (!adminToken) return;
    try {
      const next = await borixApi.getSpotifyOAuthStatus(adminToken);
      onSpotifyOAuthChanged(next);
    } catch {
      // Ignore transient refresh failure
    }
  }, [adminToken, onSpotifyOAuthChanged]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!spotifyPopupRef.current || event.source !== spotifyPopupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopSpotifyPolling();
        spotifyPopupRef.current = null;
        setSpotifyConnecting(false);
        setSpotifyOauthError(null);
        void refreshSpotifyOAuthStatus();
        onNotify('Spotify connected permanently on BORIX for all signed-in devices.');
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopSpotifyPolling();
        spotifyPopupRef.current = null;
        setSpotifyConnecting(false);
        setSpotifyOauthError(event.data.error || 'Spotify authorization failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopSpotifyPolling();
    };
  }, [onNotify, refreshSpotifyOAuthStatus, stopSpotifyPolling]);

  const handleConnectSpotify = async () => {
    if (!adminToken) return;
    setSpotifyOauthError(null);
    setSpotifyConnecting(true);
    try {
      const { url } = await borixApi.getSpotifyOAuthUrl(adminToken);
      const popup = window.open(url, 'borix_spotify_oauth', 'width=600,height=720');
      if (!popup) {
        setSpotifyConnecting(false);
        setSpotifyOauthError('Please allow popups for this site to connect your Spotify account.');
        return;
      }

      spotifyPopupRef.current = popup;
      stopSpotifyPolling();
      spotifyPollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopSpotifyPolling();
        spotifyPopupRef.current = null;
        setSpotifyConnecting(false);
        await refreshSpotifyOAuthStatus();
      }, 500);
    } catch (err) {
      setSpotifyConnecting(false);
      setSpotifyOauthError(err instanceof Error ? err.message : 'Unable to start Spotify sign-in.');
    }
  };

  const handleDisconnectSpotify = async () => {
    if (!adminToken) return;
    setSpotifyOauthError(null);
    setSpotifyDisconnecting(true);
    try {
      const res = await borixApi.logoutSpotifyOAuth(adminToken);
      onSpotifyOAuthChanged(res.spotifyOAuth);
      onNotify('Disconnected Spotify account from BORIX.');
    } catch (err) {
      setSpotifyOauthError(err instanceof Error ? err.message : 'Could not disconnect Spotify.');
    } finally {
      setSpotifyDisconnecting(false);
    }
  };

  useEffect(() => {
    setDraftSettings(settings);
  }, [settings]);

  const loadDevices = async (token: string) => {
    setScanningDevices(true);
    try {
      const res = await borixApi.scanAudioDevices(token);
      setAlsaDevices(res.devices);
      setDriverMode(res.driverMode);
      setActiveAlsaDevice(res.activeAlsaDevice);
    } catch {
      // Ignore transient scan error
    } finally {
      setScanningDevices(false);
    }
  };

  const loadUserPins = async (token: string) => {
    try {
      const res = await borixApi.listUserPins(token);
      setUserPins(res.users);
    } catch {
      // Ignore transient fetch error
    }
  };

  const isAdminUnlocked = auth.authenticated && auth.role === 'admin' && Boolean(adminToken);

  useEffect(() => {
    if (isAdminUnlocked && adminToken && activeTab === 'hardware') {
      void loadDevices(adminToken);
    }
    if (isAdminUnlocked && adminToken && activeTab === 'security') {
      void loadUserPins(adminToken);
    }
  }, [isAdminUnlocked, adminToken, activeTab]);

  const isDirtySettings = useMemo(
    () => JSON.stringify(draftSettings) !== JSON.stringify(settings),
    [draftSettings, settings]
  );

  // ---------------------------------------------------------------------------
  // PIN Gate Handlers
  // ---------------------------------------------------------------------------
  const handleSetupPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!/^[0-9]{4,8}$/.test(pinInput.trim())) {
      setAuthError('PIN must be 4 to 8 numeric digits.');
      return;
    }
    if (pinInput.trim() !== confirmPinInput.trim()) {
      setAuthError('PIN confirmation does not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await borixApi.setupPin(pinInput.trim());
      setPinInput('');
      setConfirmPinInput('');
      onAuthenticated(res.token, res.auth);
      onNotify('Admin PIN configured and Back-Office unlocked.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not save PIN.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLoginPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!pinInput.trim()) {
      setAuthError('Enter your Admin PIN.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await borixApi.loginPin(pinInput.trim());
      setPinInput('');
      onAuthenticated(res.token, res.auth);
      onNotify(
        res.auth.role === 'admin'
          ? 'Back-Office unlocked.'
          : `Signed in as ${res.auth.userLabel || 'Listener'}.`
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Incorrect PIN.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLock = async () => {
    if (!adminToken) return;
    try {
      const res = await borixApi.logout(adminToken);
      onLoggedOut(res.auth);
      onNotify('Session locked.');
    } catch {
      onLoggedOut({ ...auth, authenticated: false, role: null, userLabel: null });
    }
  };

  // ---------------------------------------------------------------------------
  // Station CRUD Handlers
  // ---------------------------------------------------------------------------
  const openCreateForm = () => {
    const nextFreq = Math.min(107.9, 89.1 + stations.length * 2.4).toFixed(1);
    setEditingId(null);
    setForm({ ...EMPTY_FORM, frequency: nextFreq });
    setStationError(null);
    setShowForm(true);
  };

  const openEditForm = (station: Station) => {
    setEditingId(station.id);
    setForm({
      name: station.name,
      frequency: station.frequency,
      streamUrl: station.streamUrl,
      flacStreamUrl: station.flacStreamUrl || '',
      genre: station.genre,
      description: station.description,
      homepageUrl: station.homepageUrl || '',
      thumbnailUrl: station.thumbnailUrl || '',
      rpChannel:
        station.rpChannel !== null && station.rpChannel !== undefined
          ? String(station.rpChannel)
          : '',
      favorite: station.favorite,
    });
    setStationError(null);
    setShowForm(true);
  };

  const handleSaveStation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setStationError(null);
    setStationBusy(true);

    const payload = {
      name: form.name.trim(),
      frequency: form.frequency.trim() || '104.5',
      streamUrl: form.streamUrl.trim(),
      flacStreamUrl: form.flacStreamUrl.trim() || undefined,
      genre: form.genre.trim() || 'Internet Radio',
      description: form.description.trim(),
      homepageUrl: form.homepageUrl.trim() || undefined,
      thumbnailUrl: form.thumbnailUrl.trim() || undefined,
      rpChannel: form.rpChannel === '' ? null : Number(form.rpChannel),
      favorite: form.favorite,
    };

    try {
      if (editingId) {
        const res = await borixApi.updateStation(editingId, payload, adminToken);
        onStationsUpdated(res.stations);
        onNotify(`Updated ${res.station.name}.`);
      } else {
        const res = await borixApi.createStation(payload, adminToken);
        onStationsUpdated(res.stations);
        onNotify(`Added ${res.station.name} to tuner dial.`);
      }
      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setStationError(err instanceof Error ? err.message : 'Could not save station.');
    } finally {
      setStationBusy(false);
    }
  };

  const handleDeleteStation = async (station: Station) => {
    if (!adminToken) return;
    setStationBusy(true);
    try {
      const res = await borixApi.deleteStation(station.id, adminToken);
      onStationsUpdated(res.stations);
      onNotify(`Removed ${station.name}.`);
    } catch (err) {
      setStationError(err instanceof Error ? err.message : 'Could not delete station.');
    } finally {
      setStationBusy(false);
    }
  };

  const handleToggleFavorite = async (station: Station) => {
    if (!adminToken) return;
    try {
      const res = await borixApi.updateStation(
        station.id,
        { favorite: !station.favorite },
        adminToken
      );
      onStationsUpdated(res.stations);
    } catch {
      // Ignore
    }
  };

  const handleMoveStation = async (index: number, direction: -1 | 1) => {
    if (!adminToken) return;
    const target = index + direction;
    if (target < 0 || target >= stations.length) return;
    const ids = stations.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    try {
      const res = await borixApi.reorderStations(ids, adminToken);
      onStationsUpdated(res.stations);
    } catch {
      // Ignore
    }
  };

  const handleResetDefaults = async () => {
    if (!adminToken) return;
    setStationBusy(true);
    try {
      const res = await borixApi.resetDefaultStations(adminToken);
      onStationsUpdated(res.stations);
      onNotify('Restored all four default Radio Paradise mixes.');
    } catch (err) {
      setStationError(err instanceof Error ? err.message : 'Could not restore defaults.');
    } finally {
      setStationBusy(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Settings & PIN Change Handlers
  // ---------------------------------------------------------------------------
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setSettingsError(null);
    setSettingsBusy(true);
    try {
      const crossfadeChanged =
        (draftSettings.spotifyCrossfadeSeconds ?? 0) !== (settings.spotifyCrossfadeSeconds ?? 0);
      const res = await borixApi.updateSettings(draftSettings, adminToken);
      onSettingsUpdated(res.settings);
      onNotify(
        crossfadeChanged
          ? 'Settings saved. Restart borix-soloist on the Pi to apply the new Spotify crossfade.'
          : 'Audio hardware and receiver settings saved.'
      );
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Could not update settings.');
    } finally {
      setSettingsBusy(false);
    }
  };

  const handleChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setPinChangeError(null);
    if (!/^[0-9]{4,8}$/.test(newPin.trim())) {
      setPinChangeError('New PIN must be 4 to 8 numeric digits.');
      return;
    }
    if (newPin.trim() !== confirmNewPin.trim()) {
      setPinChangeError('New PIN confirmation does not match.');
      return;
    }
    setPinChangeBusy(true);
    try {
      const res = await borixApi.changePin(currentPin.trim(), newPin.trim(), adminToken);
      onAuthenticated(res.token, auth);
      setCurrentPin('');
      setNewPin('');
      setConfirmNewPin('');
      onNotify('Admin PIN updated successfully.');
    } catch (err) {
      setPinChangeError(err instanceof Error ? err.message : 'Could not update PIN.');
    } finally {
      setPinChangeBusy(false);
    }
  };

  const handleCreateUserPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setUserPinError(null);
    if (!newUserLabel.trim()) {
      setUserPinError('Enter a name for this User PIN (e.g. Family or Living Room).');
      return;
    }
    if (!/^[0-9]{4,8}$/.test(newUserPin.trim())) {
      setUserPinError('User PIN must be 4 to 8 numeric digits.');
      return;
    }
    setUserPinBusy(true);
    try {
      const res = await borixApi.createUserPin(newUserLabel.trim(), newUserPin.trim(), adminToken);
      setUserPins(res.users);
      onAuthPolicyChanged({
        requirePinForListeners: true,
        hasUserPins: res.users.length > 0,
      });
      setNewUserLabel('');
      setNewUserPin('');
      onNotify(`Added User PIN for ${res.user.label}. Back-Office is hidden for this PIN.`);
    } catch (err) {
      setUserPinError(err instanceof Error ? err.message : 'Could not add User PIN.');
    } finally {
      setUserPinBusy(false);
    }
  };

  const handleDeleteUserPin = async (user: UserPinRecord) => {
    if (!adminToken) return;
    setUserPinBusy(true);
    try {
      const res = await borixApi.deleteUserPin(user.id, adminToken);
      setUserPins(res.users);
      onAuthPolicyChanged({
        requirePinForListeners: true,
        hasUserPins: res.users.length > 0,
      });
      onNotify(`Revoked User PIN for ${user.label}.`);
    } catch (err) {
      setUserPinError(err instanceof Error ? err.message : 'Could not revoke User PIN.');
    } finally {
      setUserPinBusy(false);
    }
  };

  const handleAddSpotifyPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setPresetError(null);
    setPresetBusy(true);
    try {
      const res = await borixApi.addSpotifyPreset(
        {
          name: presetName.trim(),
          uri: presetUri.trim(),
          description: presetDesc.trim(),
          coverUrl: presetCoverUrl.trim() || undefined,
          favorite: presetFavorite,
        },
        adminToken
      );
      onSpotifyPlaylistsUpdated(res.spotifyPlaylists);
      setPresetName('');
      setPresetUri('');
      setPresetDesc('');
      setPresetCoverUrl('');
      setPresetFavorite(true);
      onNotify(`Pinned Spotify playlist "${res.preset.name}" for Soloist playback.`);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Could not save Spotify playlist.');
    } finally {
      setPresetBusy(false);
    }
  };

  const handleToggleSpotifyPresetFavorite = async (preset: SpotifyPlaylistPreset) => {
    if (!adminToken) return;
    try {
      const res = await borixApi.updateSpotifyPreset(
        preset.id,
        { favorite: !preset.favorite },
        adminToken
      );
      onSpotifyPlaylistsUpdated(res.spotifyPlaylists);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Could not update playlist favorite.');
    }
  };

  const handleDeleteSpotifyPreset = async (preset: SpotifyPlaylistPreset) => {
    if (!adminToken) return;
    setPresetBusy(true);
    try {
      const res = await borixApi.deleteSpotifyPreset(preset.id, adminToken);
      onSpotifyPlaylistsUpdated(res.spotifyPlaylists);
      onNotify(`Removed Spotify playlist "${preset.name}".`);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Could not remove playlist.');
    } finally {
      setPresetBusy(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Locked / First-Run PIN Gate UI
  // ---------------------------------------------------------------------------
  if (!isAdminUnlocked) {
    return (
      <div className="max-w-lg mx-auto py-8">
        <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="w-11 h-11 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-amber-700 dark:text-amber-400">
              {auth.needsSetup ? <KeyRound className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <h1 className="font-display text-2xl font-bold text-[#1C1917] dark:text-[#F5F1EA] pt-2">
              {auth.needsSetup ? 'Set Up Back-Office PIN' : 'Unlock Back-Office'}
            </h1>
            <p className="text-sm text-[#5E564C] dark:text-[#A99F91] leading-relaxed">
              {auth.needsSetup
                ? 'Choose a 4 to 8 digit numeric PIN to protect radio station management and Raspberry Pi audio hardware settings.'
                : auth.envManaged
                  ? 'Enter the Admin PIN configured via BORIX_ADMIN_PIN in your Docker environment.'
                  : 'Enter your Admin PIN to manage stations, ALSA outputs, and Spotify receiver settings.'}
            </p>
          </div>

          <form onSubmit={auth.needsSetup ? handleSetupPin : handleLoginPin} className="space-y-4">
            <div>
              <label
                htmlFor="borix-pin"
                className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1.5"
              >
                {auth.needsSetup ? 'Create Admin PIN (4–8 digits)' : 'Admin PIN'}
              </label>
              <input
                id="borix-pin"
                type="password"
                inputMode="numeric"
                autoComplete={auth.needsSetup ? 'new-password' : 'current-password'}
                maxLength={8}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="••••"
                className="w-full h-11 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-lg tracking-[0.35em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
              />
            </div>

            {auth.needsSetup && (
              <div>
                <label
                  htmlFor="borix-pin-confirm"
                  className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1.5"
                >
                  Confirm Admin PIN
                </label>
                <input
                  id="borix-pin-confirm"
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={8}
                  value={confirmPinInput}
                  onChange={(e) => setConfirmPinInput(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="••••"
                  className="w-full h-11 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-lg tracking-[0.35em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>
            )}

            {authError && (
              <p className="text-xs font-medium text-red-700 dark:text-red-400">{authError}</p>
            )}

            <button
              type="submit"
              disabled={authBusy}
              className="w-full h-11 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] font-semibold text-sm transition-colors disabled:opacity-50 cursor-pointer"
            >
              {authBusy
                ? 'Verifying...'
                : auth.needsSetup
                  ? 'Save PIN & Open Back-Office'
                  : 'Unlock Back-Office'}
            </button>
          </form>
        </section>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Unlocked Back-Office Workspace
  // ---------------------------------------------------------------------------
  return (
    <div className="space-y-6">
      {/* Back-Office Header & Segmented Sub-Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#1C1917] dark:text-[#F5F1EA]">
            Back-Office Administration
          </h1>
          <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
            Define radio presets, configure Raspberry Pi audio output, and manage receiver security
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#EFEAE0] dark:bg-[#1C1916] border border-[#DFD8CA] dark:border-[#2E2924]">
            <button
              type="button"
              onClick={() => setActiveTab('stations')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'stations'
                  ? 'bg-white dark:bg-[#2A251F] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                  : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
              }`}
            >
              Radio Stations
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('spotify')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'spotify'
                  ? 'bg-white dark:bg-[#2A251F] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                  : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
              }`}
            >
              Spotify
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('schedules')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'schedules'
                  ? 'bg-white dark:bg-[#2A251F] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                  : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
              }`}
            >
              Schedules
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('hardware')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'hardware'
                  ? 'bg-white dark:bg-[#2A251F] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                  : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
              }`}
            >
              Audio Hardware
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('security')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'security'
                  ? 'bg-white dark:bg-[#2A251F] text-[#1C1917] dark:text-[#F5F1EA] shadow-xs'
                  : 'text-[#665E53] dark:text-[#9E9487] hover:text-[#1C1917] dark:hover:text-[#F5F1EA]'
              }`}
            >
              Security &amp; Devices
            </button>
          </div>

          <button
            type="button"
            onClick={handleLock}
            className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Lock</span>
          </button>
        </div>
      </div>

      {/* TAB 1: Radio Stations CRUD */}
      {activeTab === 'stations' && (
        <div className="space-y-6">
          {/* Station Editor Drawer/Panel */}
          {showForm && (
            <section className="rounded-xl border border-amber-600/40 dark:border-amber-400/35 bg-white dark:bg-[#1C1916] p-6 space-y-5">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  {editingId ? 'Edit Radio Station' : 'Add Radio Station'}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowForm(false);
                    setEditingId(null);
                  }}
                  aria-label="Close form"
                  className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveStation} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                  <div className="sm:col-span-6">
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Station Name *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="e.g. FIP Paris or Radio Paradise"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Dial Slot (FM)
                    </label>
                    <input
                      type="text"
                      maxLength={12}
                      value={form.frequency}
                      onChange={(e) => setForm({ ...form, frequency: e.target.value })}
                      placeholder="104.5"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Genre / Mood
                    </label>
                    <input
                      type="text"
                      maxLength={60}
                      value={form.genre}
                      onChange={(e) => setForm({ ...form, genre: e.target.value })}
                      placeholder="Jazz / Eclectic / Indie"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Primary Stream URL (AAC / MP3) *
                    </label>
                    <input
                      type="url"
                      required
                      value={form.streamUrl}
                      onChange={(e) => setForm({ ...form, streamUrl: e.target.value })}
                      placeholder="https://stream.radioparadise.com/aac-320"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Lossless FLAC Stream URL (Optional)
                    </label>
                    <input
                      type="url"
                      value={form.flacStreamUrl}
                      onChange={(e) => setForm({ ...form, flacStreamUrl: e.target.value })}
                      placeholder="https://stream.radioparadise.com/flac"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                  <div className="sm:col-span-5">
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Homepage URL (Optional)
                    </label>
                    <input
                      type="url"
                      value={form.homepageUrl}
                      onChange={(e) => setForm({ ...form, homepageUrl: e.target.value })}
                      placeholder="https://radioparadise.com/"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Radio Paradise Live Metadata
                    </label>
                    <select
                      value={form.rpChannel}
                      onChange={(e) => setForm({ ...form, rpChannel: e.target.value })}
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    >
                      <option value="">None (Standard Station)</option>
                      <option value="0">Channel 0 — Main Mix</option>
                      <option value="1">Channel 1 — Mellow Mix</option>
                      <option value="2">Channel 2 — Rock Mix</option>
                      <option value="3">Channel 3 — Global Mix</option>
                    </select>
                  </div>
                  <div className="sm:col-span-3 flex items-end">
                    <label className="flex items-center gap-2 h-10 cursor-pointer text-sm text-[#1C1917] dark:text-[#F5F1EA]">
                      <input
                        type="checkbox"
                        checked={form.favorite}
                        onChange={(e) => setForm({ ...form, favorite: e.target.checked })}
                        className="w-4 h-4 accent-amber-600"
                      />
                      <span>Mark as Favorite</span>
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Thumbnail Image URL (Optional)
                    </label>
                    <input
                      type="url"
                      value={form.thumbnailUrl}
                      onChange={(e) => setForm({ ...form, thumbnailUrl: e.target.value })}
                      placeholder="https://example.com/station-logo.jpg (leave blank for Radio Paradise art)"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                      Short Description
                    </label>
                    <input
                      type="text"
                      maxLength={240}
                      value={form.description}
                      onChange={(e) => setForm({ ...form, description: e.target.value })}
                      placeholder="Brief note shown on the tuner console"
                      className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                    />
                  </div>
                </div>

                {stationError && (
                  <p className="text-xs font-medium text-red-700 dark:text-red-400">
                    {stationError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowForm(false);
                      setEditingId(null);
                    }}
                    className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={stationBusy}
                    className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{editingId ? 'Save Changes' : 'Add Station'}</span>
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Stations Directory Table */}
          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <div>
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Configured Stations ({stations.length})
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  Changes publish immediately to every browser connected to BORIX
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleResetDefaults}
                  disabled={stationBusy}
                  className="px-3.5 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restore Defaults</span>
                </button>
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Station</span>
                </button>
              </div>
            </div>

            <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
              {stations.map((station, idx) => (
                <div
                  key={station.id}
                  className="py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <span className="w-14 shrink-0 font-mono tabular-nums text-xs font-semibold text-amber-700 dark:text-amber-400 pt-0.5">
                      {station.frequency}
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                        {station.name}
                      </p>
                      <p className="text-xs font-mono text-[#6B6257] dark:text-[#9A9083] truncate mt-0.5">
                        {station.streamUrl}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 self-end md:self-center">
                    <button
                      type="button"
                      onClick={() => handleMoveStation(idx, -1)}
                      disabled={idx === 0}
                      aria-label={`Move ${station.name} up`}
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] disabled:opacity-30 hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveStation(idx, 1)}
                      disabled={idx === stations.length - 1}
                      aria-label={`Move ${station.name} down`}
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] disabled:opacity-30 hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleFavorite(station)}
                      aria-label={`Toggle favorite for ${station.name}`}
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-amber-600 cursor-pointer"
                    >
                      <Star
                        className={`w-3.5 h-3.5 ${
                          station.favorite
                            ? 'text-amber-600 dark:text-amber-400 fill-amber-600 dark:fill-amber-400'
                            : ''
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onTestPlayStation(station.id)}
                      aria-label={`Test play ${station.name}`}
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditForm(station)}
                      aria-label={`Edit ${station.name}`}
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteStation(station)}
                      aria-label={`Delete ${station.name}`}
                      className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 1B: Spotify Account Connection & Curated Soloist Playlist Presets */}
      {activeTab === 'spotify' && (
        <div className="space-y-6">
          {/* Permanent Spotify Account Connection (Admin Only) */}
          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <div>
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Spotify Account
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  Connect once — BORIX stores credentials encrypted and keeps Spotify linked across every signed-in device and restart
                </p>
              </div>

              <div className="shrink-0">
                {spotifyOAuth.connected ? (
                  <button
                    type="button"
                    onClick={() => void handleDisconnectSpotify()}
                    disabled={spotifyDisconnecting}
                    className="h-9 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-red-500/60 hover:text-red-700 dark:hover:text-red-400 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>
                      {spotifyDisconnecting
                        ? 'Disconnecting...'
                        : `Disconnect ${spotifyOAuth.displayName || 'Spotify'}`}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleConnectSpotify()}
                    disabled={spotifyConnecting || !spotifyOAuth.configured}
                    className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors disabled:opacity-45 cursor-pointer"
                  >
                    <ListMusic className="w-3.5 h-3.5" />
                    <span>{spotifyConnecting ? 'Connecting...' : 'Connect Spotify Account'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-[#5E564C] dark:text-[#A99F91]">
              <span
                className={`font-medium ${
                  spotifyOAuth.connected
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-[#6B6257] dark:text-[#A1978A]'
                }`}
              >
                {spotifyOAuth.connected ? 'Connected permanently' : 'Not connected'}
              </span>
              {spotifyOAuth.connected && spotifyOAuth.displayName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#1C1917] dark:text-[#F5F1EA] font-medium">
                    {spotifyOAuth.displayName}
                  </span>
                </>
              )}
              {spotifyOAuth.connected && spotifyOAuth.product && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{spotifyOAuth.product}</span>
                </>
              )}
              {!spotifyOAuth.configured && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Configure SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Settings &gt; Secrets (or your Raspberry Pi .env)
                  </span>
                </>
              )}
            </div>

            {spotifyOauthError && (
              <p className="text-xs font-medium text-red-700 dark:text-red-400">
                {spotifyOauthError}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
            <div className="pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Pin Spotify Playlists for Soloist
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Pinned playlists appear in the Spotify Connect tab so signed-in listeners can play them through the Raspberry Pi aux jack.
              </p>
            </div>

            <form onSubmit={handleAddSpotifyPreset} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-4">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Playlist Title *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="e.g. Sunday Morning Jazz"
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Spotify Playlist URL or URI *
                  </label>
                  <input
                    type="text"
                    required
                    value={presetUri}
                    onChange={(e) => setPresetUri(e.target.value)}
                    placeholder="https://open.spotify.com/playlist/..."
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="submit"
                    disabled={presetBusy}
                    className="w-full h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Pin Playlist</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-5">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Short Note (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={200}
                    value={presetDesc}
                    onChange={(e) => setPresetDesc(e.target.value)}
                    placeholder="Acoustic brunch grooves for the kitchen speakers"
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Cover Image URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={presetCoverUrl}
                    onChange={(e) => setPresetCoverUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <label className="flex items-center gap-2 h-10 cursor-pointer text-sm text-[#1C1917] dark:text-[#F5F1EA]">
                    <input
                      type="checkbox"
                      checked={presetFavorite}
                      onChange={(e) => setPresetFavorite(e.target.checked)}
                      className="w-4 h-4 accent-amber-600"
                    />
                    <span>Show in Favorites</span>
                  </label>
                </div>
              </div>

              {presetError && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">{presetError}</p>
              )}
            </form>

            <div className="pt-2 border-t border-[#EAE4D8] dark:border-[#2A2520]">
              {spotifyPlaylists.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
                  No pinned Spotify playlists yet. Paste a Spotify playlist link above or star any playlist as Admin on the Spotify Connect tab.
                </p>
              ) : (
                <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
                  {spotifyPlaylists.map((preset) => (
                    <div
                      key={preset.id}
                      className="py-3 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {preset.coverUrl && (
                          <img
                            src={preset.coverUrl}
                            alt={preset.name}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-md object-cover border border-[#DFD8CA] dark:border-[#322C26] shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                            {preset.name}
                          </p>
                          <p className="text-xs font-mono text-[#6B6257] dark:text-[#9A9083] truncate mt-0.5">
                            {preset.uri}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleToggleSpotifyPresetFavorite(preset)}
                          aria-label={`Toggle favorite for ${preset.name}`}
                          className="w-8 h-8 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] flex items-center justify-center text-[#5E564C] dark:text-[#A89F92] hover:text-amber-600 cursor-pointer"
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              preset.favorite
                                ? 'text-amber-600 dark:text-amber-400 fill-amber-600 dark:fill-amber-400'
                                : ''
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          disabled={presetBusy}
                          onClick={() => void handleDeleteSpotifyPreset(preset)}
                          className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#6B6257] dark:text-[#A89F92] hover:text-red-600 dark:hover:text-red-400 flex items-center gap-1.5 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'schedules' && (
        <SchedulesTab
          adminToken={adminToken}
          stations={stations}
          spotifyPlaylists={spotifyPlaylists}
          settings={settings}
          schedules={schedules}
          scheduleStatus={scheduleStatus}
          onSchedulesUpdated={onSchedulesUpdated}
          onScheduleStatusUpdated={onScheduleStatusUpdated}
          onAdminTurnOnOverride={onAdminTurnOnOverride}
          onAdminFadeOff={onAdminFadeOff}
          onNotify={onNotify}
        />
      )}

      {/* TAB 2: Raspberry Pi Audio Hardware & Receiver Config */}
      {activeTab === 'hardware' && (
        <form onSubmit={handleSaveSettings} className="space-y-6">
          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <div className="flex items-center gap-2.5">
                <Sliders className="w-5 h-5 text-amber-700 dark:text-amber-400" />
                <div>
                  <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                    Audio Output Routing
                  </h2>
                  <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                    Driver: {driverMode === 'alsa' ? `Raspberry Pi ALSA (${activeAlsaDevice})` : 'Browser Preview Mode (ALSA activates inside Raspberry Pi Docker)'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => adminToken && loadDevices(adminToken)}
                disabled={scanningDevices}
                className="px-3.5 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanningDevices ? 'animate-spin' : ''}`} />
                <span>Scan ALSA Cards</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(
                [
                  {
                    mode: 'headphone_jack' as OutputMode,
                    title: '3.5mm Headphone Jack',
                    desc: 'Built-in Raspberry Pi 3B+ / 4 analog stereo jack',
                  },
                  {
                    mode: 'usb_dac' as OutputMode,
                    title: 'USB Audio DAC',
                    desc: 'Auto-target connected USB DAC or Hi-Fi HAT',
                  },
                  {
                    mode: 'custom' as OutputMode,
                    title: 'Custom ALSA Device',
                    desc: 'Specify an explicit ALSA device string from aplay -l',
                  },
                ] as const
              ).map((option) => {
                const selected = draftSettings.outputMode === option.mode;
                return (
                  <button
                    key={option.mode}
                    type="button"
                    onClick={() =>
                      setDraftSettings({ ...draftSettings, outputMode: option.mode })
                    }
                    className={`text-left p-4 rounded-lg border transition-colors cursor-pointer ${
                      selected
                        ? 'border-amber-600 dark:border-amber-400 bg-[#FAF4E8] dark:bg-[#241E17]'
                        : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE]/50 dark:bg-[#141210] hover:border-[#C5BCAC] dark:hover:border-[#423A32]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-[#1C1917] dark:text-[#F5F1EA]">
                        {option.title}
                      </span>
                      {selected && (
                        <Check className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-1">
                      {option.desc}
                    </p>
                  </button>
                );
              })}
            </div>

            {draftSettings.outputMode === 'custom' && (
              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Custom ALSA Device Identifier
                </label>
                <input
                  type="text"
                  maxLength={64}
                  value={draftSettings.customAlsaDevice}
                  onChange={(e) =>
                    setDraftSettings({ ...draftSettings, customAlsaDevice: e.target.value })
                  }
                  placeholder="plughw:CARD=DAC,DEV=0"
                  className="w-full max-w-md h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                />
              </div>
            )}

            {alsaDevices.length > 0 && (
              <div className="pt-3 border-t border-[#EAE4D8] dark:border-[#2A2520]">
                <p className="text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-2">
                  Detected &amp; Available ALSA Targets
                </p>
                <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E] text-xs">
                  {alsaDevices.map((dev) => (
                    <div key={dev.id} className="py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <span className="font-medium text-[#1C1917] dark:text-[#F5F1EA]">
                          {dev.label}
                        </span>
                        <span className="mx-2 text-[#8E8477]">·</span>
                        <span className="font-mono text-[#6B6257] dark:text-[#9A9083]">
                          {dev.id}
                        </span>
                      </div>
                      <span
                        className={
                          dev.detected
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium whitespace-nowrap'
                            : 'text-[#8E8477] whitespace-nowrap'
                        }
                      >
                        {dev.detected ? 'Detected' : 'Profile'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Spotify Receiver & Volume Limits */}
          <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
            <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA] pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              Receiver &amp; Volume Limits
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Spotify Connect Device Name
                </label>
                <input
                  type="text"
                  maxLength={40}
                  value={draftSettings.spotifyDeviceName}
                  onChange={(e) =>
                    setDraftSettings({ ...draftSettings, spotifyDeviceName: e.target.value })
                  }
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-display font-bold uppercase tracking-wider text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Preferred Default Stream Quality
                </label>
                <select
                  value={draftSettings.preferredQuality}
                  onChange={(e) =>
                    setDraftSettings({
                      ...draftSettings,
                      preferredQuality: e.target.value as StreamQuality,
                    })
                  }
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                >
                  <option value="aac">AAC 320 kbps (Fastest buffering)</option>
                  <option value="flac">FLAC Lossless (CD Quality where supported)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Default Startup Volume ({draftSettings.defaultVolume}%)
                </label>
                <input
                  type="range"
                  min={0}
                  max={draftSettings.maxVolume}
                  value={draftSettings.defaultVolume}
                  onChange={(e) =>
                    setDraftSettings({ ...draftSettings, defaultVolume: Number(e.target.value) })
                  }
                  className="w-full accent-amber-600 dark:accent-amber-400"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Maximum Safety Volume ({draftSettings.maxVolume}%)
                </label>
                <input
                  type="range"
                  min={20}
                  max={100}
                  value={draftSettings.maxVolume}
                  onChange={(e) => {
                    const nextMax = Number(e.target.value);
                    setDraftSettings({
                      ...draftSettings,
                      maxVolume: nextMax,
                      defaultVolume: Math.min(draftSettings.defaultVolume, nextMax),
                    });
                  }}
                  className="w-full accent-amber-600 dark:accent-amber-400"
                />
              </div>
            </div>

            <label className="flex items-start gap-3 pt-2 cursor-pointer">
              <input
                type="checkbox"
                checked={draftSettings.autoTakeoverSpotify}
                onChange={(e) =>
                  setDraftSettings({
                    ...draftSettings,
                    autoTakeoverSpotify: e.target.checked,
                  })
                }
                className="w-4 h-4 mt-0.5 accent-amber-600"
              />
              <div>
                <span className="text-sm font-medium text-[#1C1917] dark:text-[#F5F1EA]">
                  Auto-pause internet radio when Spotify Connect starts
                </span>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                  Recommended on Raspberry Pi so the ALSA sound card hands over cleanly without audio lockups.
                </p>
              </div>
            </label>

            <div className="pt-3 border-t border-[#E6DFD3] dark:border-[#2B2621] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="borix-spotify-crossfade"
                  className="text-sm font-medium text-[#1C1917] dark:text-[#F5F1EA]"
                >
                  Spotify Track Transitions (Crossfade)
                </label>
                <span className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400">
                  {(draftSettings.spotifyCrossfadeSeconds ?? 0) === 0
                    ? 'Pure Gapless (Off)'
                    : `${draftSettings.spotifyCrossfadeSeconds}s Crossfade`}
                </span>
              </div>

              <input
                id="borix-spotify-crossfade"
                type="range"
                min={0}
                max={12}
                step={1}
                value={draftSettings.spotifyCrossfadeSeconds ?? 0}
                onChange={(e) =>
                  setDraftSettings({
                    ...draftSettings,
                    spotifyCrossfadeSeconds: Number(e.target.value),
                  })
                }
                className="w-full accent-amber-600 dark:accent-amber-400"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[0, 2, 4, 6, 8, 12].map((sec) => {
                    const active = (draftSettings.spotifyCrossfadeSeconds ?? 0) === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() =>
                          setDraftSettings({
                            ...draftSettings,
                            spotifyCrossfadeSeconds: sec,
                          })
                        }
                        className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors cursor-pointer ${
                          active
                            ? 'bg-amber-600 dark:bg-amber-500 text-white dark:text-[#141210] border-amber-600 dark:border-amber-500 font-semibold'
                            : 'bg-[#F7F4EE] dark:bg-[#141210] text-[#5E564C] dark:text-[#B5ACA0] border-[#DFD8CA] dark:border-[#322C26] hover:border-amber-600/60 dark:hover:border-amber-400/60'
                        }`}
                      >
                        {sec === 0 ? 'Off' : `${sec}s`}
                      </button>
                    );
                  })}
                </div>
                <span className="text-[11px] font-mono text-[#7C7266] dark:text-[#9E9487]">
                  0s – 12s
                </span>
              </div>

              <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">
                Set to Off for pure gapless playback, or blend consecutive Spotify tracks by 1–12 seconds.
                Takes effect after restarting the Soloist receiver (<code className="font-mono text-[11px]">docker compose restart borix-soloist</code>).
              </p>
            </div>

            <div className="pt-3 border-t border-[#E6DFD3] dark:border-[#2B2621] space-y-3">
              <div>
                <h3 className="text-sm font-medium text-[#1C1917] dark:text-[#F5F1EA]">
                  Spotify Queue Reshuffle Limit
                </h3>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  Shared allowance for listeners using the Reshuffle button in the Spotify Queue. Admins always have unlimited reshuffles.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="borix-reshuffle-limit"
                    className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1"
                  >
                    Listener Queue Reshuffles (1–50)
                  </label>
                  <input
                    id="borix-reshuffle-limit"
                    type="number"
                    min={1}
                    max={50}
                    step={1}
                    value={draftSettings.spotifyReshuffleLimit ?? 5}
                    onChange={(e) => {
                      const raw = Math.round(Number(e.target.value));
                      setDraftSettings({
                        ...draftSettings,
                        spotifyReshuffleLimit: Number.isFinite(raw)
                          ? Math.max(1, Math.min(50, raw))
                          : 5,
                      });
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="borix-reshuffle-window"
                    className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1"
                  >
                    Renewal Window (minutes, 5–180)
                  </label>
                  <input
                    id="borix-reshuffle-window"
                    type="number"
                    min={5}
                    max={180}
                    step={1}
                    value={draftSettings.spotifyReshuffleWindowMinutes ?? 30}
                    onChange={(e) => {
                      const raw = Math.round(Number(e.target.value));
                      setDraftSettings({
                        ...draftSettings,
                        spotifyReshuffleWindowMinutes: Number.isFinite(raw)
                          ? Math.max(5, Math.min(180, raw))
                          : 30,
                      });
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
              </div>

              <p className="text-[11px] font-mono tabular-nums text-[#7C7266] dark:text-[#9E9487]">
                Full allowance resets {draftSettings.spotifyReshuffleWindowMinutes ?? 30} minutes after the first listener reshuffle in a window.
              </p>
            </div>

            {settingsError && (
              <p className="text-xs font-medium text-red-700 dark:text-red-400">{settingsError}</p>
            )}

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={settingsBusy || !isDirtySettings}
                className="px-5 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-2 disabled:opacity-40 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{settingsBusy ? 'Saving...' : 'Save Hardware Settings'}</span>
              </button>
            </div>
          </section>
        </form>
      )}

      {/* TAB 3: Admin Account 2FA, Trusted Devices, Listener User PINs & Admin PIN */}
      {activeTab === 'security' && adminToken && (
        <div className="space-y-6">
          <SecurityDevicesPanel
            auth={auth}
            adminToken={adminToken}
            onAuthUpdated={onAuthPolicyChanged}
            onNotify={onNotify}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 7 Columns: Listener User PINs (Hide Back-Office) */}
          <section className="lg:col-span-7 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <div className="flex items-center gap-2.5">
                <Users className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
                <div>
                  <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                    User PINs (Hide Back-Office)
                  </h2>
                  <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                    Signing in with a User PIN opens Tuner and Spotify Connect while hiding Back-Office completely.
                  </p>
                </div>
              </div>
            </div>

            {/* Always-Enforced Read-Only Viewer Policy Notice */}
            <div className="flex items-start gap-3 p-4 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/60 dark:bg-[#141210]">
              <Lock className="w-4 h-4 mt-0.5 text-amber-700 dark:text-amber-400 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                  Signed-out viewers are always read-only
                </p>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5 leading-relaxed">
                  Visitors who have not signed in can only view Live Now Playing (track info, VFD equalizer, and current volume level). Listener PINs unlock playback controls only on authorized devices, while Admin access requires username, password, and 2FA.
                </p>
              </div>
            </div>

            {/* Create User PIN Form */}
            <form onSubmit={handleCreateUserPin} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-6">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Listener Label
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={newUserLabel}
                    onChange={(e) => setNewUserLabel(e.target.value)}
                    placeholder="e.g. Family, Living Room, Guest"
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    PIN (4–8 digits)
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={newUserPin}
                    onChange={(e) => setNewUserPin(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="••••"
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tracking-[0.25em] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="submit"
                    disabled={userPinBusy}
                    className="w-full h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add PIN</span>
                  </button>
                </div>
              </div>

              {userPinError && (
                <p className="text-xs font-medium text-red-700 dark:text-red-400">
                  {userPinError}
                </p>
              )}
            </form>

            {/* Configured User PINs List */}
            <div className="pt-2 border-t border-[#EAE4D8] dark:border-[#2A2520]">
              {userPins.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
                  No User PINs created yet. Add one above so listeners can tune stations without seeing Back-Office.
                </p>
              ) : (
                <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
                  {userPins.map((user) => (
                    <div
                      key={user.id}
                      className="py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                          {user.label}
                        </p>
                        <p className="text-xs text-[#6B6257] dark:text-[#9A9083] mt-0.5">
                          Listener access only · Back-Office hidden
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteUserPin(user)}
                        disabled={userPinBusy}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#6B6257] dark:text-[#A89F92] hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/40 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Revoke</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Right 5 Columns: Admin PIN Rotation */}
          <section className="lg:col-span-5 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
            <div className="pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Admin PIN
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Full access including Back-Office. Hashed on the server with scrypt.
              </p>
            </div>

            {auth.envManaged ? (
              <p className="text-sm text-[#575047] dark:text-[#B5ACA0] leading-relaxed">
                Your Admin PIN is controlled by{' '}
                <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-[#F1ECE2] dark:bg-[#141210]">
                  BORIX_ADMIN_PIN
                </code>{' '}
                in Docker. Update your{' '}
                <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-[#F1ECE2] dark:bg-[#141210]">
                  .env
                </code>{' '}
                file and restart to change it.
              </p>
            ) : (
              <form onSubmit={handleChangePin} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Current Admin PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value.replace(/[^0-9]/g, ''))}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tracking-[0.3em] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    New Admin PIN (4–8 digits)
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value.replace(/[^0-9]/g, ''))}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tracking-[0.3em] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Confirm New Admin PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={confirmNewPin}
                    onChange={(e) => setConfirmNewPin(e.target.value.replace(/[^0-9]/g, ''))}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tracking-[0.3em] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>

                {pinChangeError && (
                  <p className="text-xs font-medium text-red-700 dark:text-red-400">
                    {pinChangeError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={pinChangeBusy}
                  className="w-full px-5 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {pinChangeBusy ? 'Updating PIN...' : 'Update Admin PIN'}
                </button>
              </form>
            )}
          </section>
          </div>
        </div>
      )}
    </div>
  );
};
