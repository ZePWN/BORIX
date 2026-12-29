import React, { useEffect, useState } from 'react';
import { Check, Edit3, Lock, Plus, Trash2, Users, X } from 'lucide-react';
import {
  inferRolePreset,
  ROLE_PRESET_PERMISSIONS,
} from '../shared/types';
import type {
  AdminAuthStatus,
  UserPermissions,
  UserPinRecord,
  UserRolePreset,
} from '../shared/types';
import { borixApi } from '../lib/api';

const ROLE_LABELS: Record<UserRolePreset, string> = {
  listener: 'Listener',
  guest: 'Guest',
  household: 'Household',
  custom: 'Custom',
};

const ROLE_ORDER: UserRolePreset[] = ['listener', 'guest', 'household', 'custom'];

const PERMISSION_META: Array<{
  key: keyof UserPermissions;
  title: string;
  shortLabel: string;
  description: string;
}> = [
  {
    key: 'playback',
    title: 'Playback & Radio Stations',
    shortLabel: 'Playback',
    description: 'Play, pause, stop, skip, switch stations, and change stream quality.',
  },
  {
    key: 'spotify',
    title: 'Spotify Playlists & Reshuffle',
    shortLabel: 'Spotify',
    description: 'Start saved playlists and toggle shuffle or reshuffle the queue.',
  },
  {
    key: 'volume',
    title: 'Volume & Mute',
    shortLabel: 'Volume',
    description: 'Adjust speaker volume level and mute or unmute audio.',
  },
  {
    key: 'schedules',
    title: 'Sleep & Wake Schedules',
    shortLabel: 'Schedules',
    description: 'View scheduled rules, toggle them on/off, and use scheduled sleep/wake.',
  },
];

function summarizePermissions(perms: UserPermissions): string {
  const enabled = PERMISSION_META.filter((item) => perms[item.key]).map((item) => item.shortLabel);
  return enabled.length > 0 ? enabled.join(', ') : 'View only (no controls)';
}

interface PermissionEditorProps {
  role: UserRolePreset;
  permissions: UserPermissions;
  disabled?: boolean;
  onSelectRole: (role: UserRolePreset) => void;
  onTogglePermission: (key: keyof UserPermissions) => void;
}

const PermissionEditor: React.FC<PermissionEditorProps> = ({
  role,
  permissions,
  disabled,
  onSelectRole,
  onTogglePermission,
}) => (
  <div className="space-y-3">
    <div>
      <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1.5">
        Role Preset
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        {ROLE_ORDER.map((preset) => {
          const active = role === preset;
          return (
            <button
              key={preset}
              type="button"
              disabled={disabled}
              onClick={() => onSelectRole(preset)}
              className={`h-8 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                active
                  ? 'border-amber-600 dark:border-amber-400 bg-amber-600 dark:bg-amber-500 text-white dark:text-[#141210]'
                  : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60'
              }`}
            >
              {ROLE_LABELS[preset]}
            </button>
          );
        })}
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {PERMISSION_META.map((item) => {
        const checked = permissions[item.key];
        return (
          <label
            key={item.key}
            className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors cursor-pointer ${
              checked
                ? 'border-amber-600/45 dark:border-amber-400/40 bg-amber-50/55 dark:bg-amber-950/15'
                : 'border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/45 dark:bg-[#141210]'
            } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onTogglePermission(item.key)}
              className="mt-0.5 accent-amber-600 dark:accent-amber-400 cursor-pointer"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                {item.title}
              </p>
              <p className="text-[11px] text-[#6B6257] dark:text-[#9A9083] leading-snug mt-0.5">
                {item.description}
              </p>
            </div>
          </label>
        );
      })}
    </div>
  </div>
);

interface UserPinsPanelProps {
  adminToken: string;
  onAuthPolicyChanged: (patch: Partial<AdminAuthStatus>) => void;
  onNotify: (message: string) => void;
}

export const UserPinsPanel: React.FC<UserPinsPanelProps> = ({
  adminToken,
  onAuthPolicyChanged,
  onNotify,
}) => {
  const [userPins, setUserPins] = useState<UserPinRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Create form state
  const [newLabel, setNewLabel] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newRole, setNewRole] = useState<UserRolePreset>('listener');
  const [newPerms, setNewPerms] = useState<UserPermissions>({
    ...ROLE_PRESET_PERMISSIONS.listener,
  });
  const [createError, setCreateError] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editPin, setEditPin] = useState('');
  const [editRole, setEditRole] = useState<UserRolePreset>('listener');
  const [editPerms, setEditPerms] = useState<UserPermissions>({
    ...ROLE_PRESET_PERMISSIONS.listener,
  });
  const [editError, setEditError] = useState<string | null>(null);

  const loadUserPins = async () => {
    setLoading(true);
    try {
      const res = await borixApi.listUserPins(adminToken);
      setUserPins(res.users);
    } catch {
      // Ignore transient fetch failure
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadUserPins();
  }, [adminToken]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!newLabel.trim()) {
      setCreateError('Enter a name for this User PIN (e.g. Family or Living Room).');
      return;
    }
    if (!/^[0-9]{4,8}$/.test(newPin.trim())) {
      setCreateError('User PIN must be 4 to 8 numeric digits.');
      return;
    }
    setBusy(true);
    try {
      const res = await borixApi.createUserPin(newLabel.trim(), newPin.trim(), adminToken, {
        role: newRole,
        permissions: newPerms,
      });
      setUserPins(res.users);
      onAuthPolicyChanged({
        requirePinForListeners: true,
        hasUserPins: res.users.length > 0,
      });
      setNewLabel('');
      setNewPin('');
      setNewRole('listener');
      setNewPerms({ ...ROLE_PRESET_PERMISSIONS.listener });
      onNotify(
        `Added ${ROLE_LABELS[res.user.role]} PIN for ${res.user.label}. Back-Office stays hidden.`
      );
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not add User PIN.');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (user: UserPinRecord) => {
    setEditError(null);
    if (editingId === user.id) {
      setEditingId(null);
      return;
    }
    setEditingId(user.id);
    setEditLabel(user.label);
    setEditPin('');
    setEditRole(user.role);
    setEditPerms({ ...user.permissions });
  };

  const handleSaveEdit = async (e: React.FormEvent, user: UserPinRecord) => {
    e.preventDefault();
    setEditError(null);
    if (!editLabel.trim()) {
      setEditError('Enter a name for this User PIN.');
      return;
    }
    const trimmedPin = editPin.trim();
    if (trimmedPin.length > 0 && !/^[0-9]{4,8}$/.test(trimmedPin)) {
      setEditError('New PIN must be 4 to 8 numeric digits.');
      return;
    }
    setBusy(true);
    try {
      const res = await borixApi.updateUserPin(
        user.id,
        {
          label: editLabel.trim(),
          role: editRole,
          permissions: editPerms,
          ...(trimmedPin.length > 0 ? { pin: trimmedPin } : {}),
        },
        adminToken
      );
      setUserPins(res.users);
      setEditingId(null);
      setEditPin('');
      onNotify(
        res.signedOutSessions
          ? `Updated ${res.user.label} and signed out active sessions using the old PIN.`
          : `Updated role and permissions for ${res.user.label}.`
      );
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not save changes.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (user: UserPinRecord) => {
    setCreateError(null);
    setEditError(null);
    setBusy(true);
    try {
      const res = await borixApi.deleteUserPin(user.id, adminToken);
      setUserPins(res.users);
      if (editingId === user.id) setEditingId(null);
      onAuthPolicyChanged({
        requirePinForListeners: true,
        hasUserPins: res.users.length > 0,
      });
      onNotify(`Revoked User PIN for ${user.label} and signed out its sessions.`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not revoke User PIN.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="lg:col-span-7 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
      <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
        <div className="flex items-center gap-2.5">
          <Users className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
          <div>
            <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
              User PINs &amp; Permissions
            </h2>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
              Assign role presets, fine-tune permissions, or rotate PIN codes. Back-Office stays strictly Admin-only.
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
            Listener PINs only work on authorized devices and are enforced on the server. Changing a PIN code immediately signs out any device using the old code.
          </p>
        </div>
      </div>

      {/* Create User PIN Form */}
      <form onSubmit={handleCreate} className="space-y-4 pb-2">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-6">
            <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
              Listener Label
            </label>
            <input
              type="text"
              maxLength={40}
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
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
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="••••"
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tracking-[0.25em] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
            />
          </div>
          <div className="sm:col-span-3 flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="w-full h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add PIN</span>
            </button>
          </div>
        </div>

        <PermissionEditor
          role={newRole}
          permissions={newPerms}
          disabled={busy}
          onSelectRole={(preset) => {
            setNewRole(preset);
            if (preset !== 'custom') {
              setNewPerms({ ...ROLE_PRESET_PERMISSIONS[preset] });
            }
          }}
          onTogglePermission={(key) => {
            const next = { ...newPerms, [key]: !newPerms[key] };
            setNewPerms(next);
            setNewRole(inferRolePreset(next));
          }}
        />

        {createError && (
          <p className="text-xs font-medium text-red-700 dark:text-red-400">{createError}</p>
        )}
      </form>

      {/* Configured User PINs List */}
      <div className="pt-3 border-t border-[#EAE4D8] dark:border-[#2A2520]">
        {loading && userPins.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
            Loading User PINs...
          </p>
        ) : userPins.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
            No User PINs created yet. Add one above so listeners can tune stations without seeing Back-Office.
          </p>
        ) : (
          <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
            {userPins.map((user) => {
              const isEditing = editingId === user.id;
              return (
                <div key={user.id} className="py-3.5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                        {user.label}
                      </p>
                      <p className="text-xs text-[#6B6257] dark:text-[#9A9083] mt-0.5">
                        <span className="font-medium text-amber-800 dark:text-amber-300">
                          {ROLE_LABELS[user.role]}
                        </span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>{summarizePermissions(user.permissions)}</span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                      <button
                        type="button"
                        onClick={() => startEdit(user)}
                        disabled={busy}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {isEditing ? (
                          <>
                            <X className="w-3.5 h-3.5" />
                            <span>Close</span>
                          </>
                        ) : (
                          <>
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(user)}
                        disabled={busy}
                        className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#6B6257] dark:text-[#A89F92] hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/40 flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Revoke</span>
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <form
                      onSubmit={(e) => void handleSaveEdit(e, user)}
                      className="p-4 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/55 dark:bg-[#141210] space-y-4"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                        <div className="sm:col-span-7">
                          <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                            Listener Label
                          </label>
                          <input
                            type="text"
                            maxLength={40}
                            value={editLabel}
                            onChange={(e) => setEditLabel(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                            New PIN (Optional, 4–8 digits)
                          </label>
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={8}
                            value={editPin}
                            onChange={(e) => setEditPin(e.target.value.replace(/[^0-9]/g, ''))}
                            placeholder="Leave blank to keep"
                            className="w-full h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] font-mono tracking-[0.2em] text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                          />
                        </div>
                      </div>

                      {editPin.trim().length > 0 && (
                        <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                          Saving a new PIN will immediately sign out all devices currently using {user.label}&apos;s old PIN.
                        </p>
                      )}

                      <PermissionEditor
                        role={editRole}
                        permissions={editPerms}
                        disabled={busy}
                        onSelectRole={(preset) => {
                          setEditRole(preset);
                          if (preset !== 'custom') {
                            setEditPerms({ ...ROLE_PRESET_PERMISSIONS[preset] });
                          }
                        }}
                        onTogglePermission={(key) => {
                          const next = { ...editPerms, [key]: !editPerms[key] };
                          setEditPerms(next);
                          setEditRole(inferRolePreset(next));
                        }}
                      />

                      {editError && (
                        <p className="text-xs font-medium text-red-700 dark:text-red-400">
                          {editError}
                        </p>
                      )}

                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          disabled={busy}
                          className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#6B6257] dark:text-[#A1978A] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={busy}
                          className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{busy ? 'Saving...' : 'Save Changes'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
