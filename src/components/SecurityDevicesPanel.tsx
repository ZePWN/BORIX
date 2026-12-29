import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { AdminAuthStatus, PinSessionPolicy, TrustedDeviceRecord } from '../shared/types';
import { borixApi } from '../lib/api';

const TIMEOUT_PRESETS: { label: string; minutes: number }[] = [
  { label: '15m', minutes: 15 },
  { label: '1h', minutes: 60 },
  { label: '8h', minutes: 8 * 60 },
  { label: '24h', minutes: 24 * 60 },
  { label: '7d', minutes: 7 * 24 * 60 },
  { label: '30d', minutes: 30 * 24 * 60 },
];

type DurationUnit = 'minutes' | 'hours' | 'days';

function splitDurationMinutes(totalMinutes: number): { value: number; unit: DurationUnit } {
  if (totalMinutes >= 1440 && totalMinutes % 1440 === 0) {
    return { value: totalMinutes / 1440, unit: 'days' };
  }
  if (totalMinutes >= 60 && totalMinutes % 60 === 0) {
    return { value: totalMinutes / 60, unit: 'hours' };
  }
  return { value: Math.max(1, totalMinutes), unit: 'minutes' };
}

function toTotalMinutes(value: number, unit: DurationUnit): number {
  const safe = Math.max(1, Math.round(value));
  if (unit === 'days') return Math.min(525600, safe * 1440);
  if (unit === 'hours') return Math.min(525600, safe * 60);
  return Math.min(525600, safe);
}

function formatPolicySummary(policy: PinSessionPolicy): string {
  if (policy.mode === 'never') {
    return 'Authorized devices stay signed in until explicitly locked, the device is revoked, or the listener PIN is deleted.';
  }
  const { value, unit } = splitDurationMinutes(policy.durationMinutes);
  const label = value === 1 ? unit.slice(0, -1) : unit;
  return `Authorized devices stay signed in for ${value} ${label} before listeners must re-enter a PIN.`;
}

interface SecurityDevicesPanelProps {
  auth: AdminAuthStatus;
  adminToken: string;
  onAuthUpdated: (patch: Partial<AdminAuthStatus>) => void;
  onNotify: (message: string) => void;
}

export const SecurityDevicesPanel: React.FC<SecurityDevicesPanelProps> = ({
  auth,
  adminToken,
  onAuthUpdated,
  onNotify,
}) => {
  // Admin Account Form
  const [username, setUsername] = useState(auth.adminUsername || 'admin');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);

  // TOTP 2FA Enrollment State
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [enrollDeviceLabel, setEnrollDeviceLabel] = useState('Primary Admin Browser');
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  // Regenerate / Disable 2FA Form
  const [manageMode, setManageMode] = useState<'none' | 'regenerate' | 'disable'>('none');
  const [managePassword, setManagePassword] = useState('');
  const [manageCode, setManageCode] = useState('');

  // Trusted Devices State
  const [devices, setDevices] = useState<TrustedDeviceRecord[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [trustLabel, setTrustLabel] = useState('');
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);

  // PIN Session Timeout Policy State
  const initialSplit = splitDurationMinutes(auth.pinSessionPolicy?.durationMinutes ?? 720);
  const [timeoutMode, setTimeoutMode] = useState<'duration' | 'never'>(
    auth.pinSessionPolicy?.mode ?? 'duration'
  );
  const [customValue, setCustomValue] = useState<string>(String(initialSplit.value));
  const [customUnit, setCustomUnit] = useState<DurationUnit>(initialSplit.unit);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);

  const syncPolicyState = (policy: PinSessionPolicy) => {
    setTimeoutMode(policy.mode);
    const split = splitDurationMinutes(policy.durationMinutes);
    setCustomValue(String(split.value));
    setCustomUnit(split.unit);
  };

  const loadDevices = async () => {
    setDevicesLoading(true);
    try {
      const res = await borixApi.listTrustedDevices(adminToken);
      setDevices(res.devices);
      if (res.pinSessionPolicy) {
        syncPolicyState(res.pinSessionPolicy);
      }
      onAuthUpdated({
        requireDeviceAuth: true,
        hasAdminAccount: res.hasAdminAccount,
        adminUsername: res.adminUsername,
        totpEnabled: res.totpEnabled,
        trustedDeviceCount: res.devices.length,
        recoveryCodesRemaining: res.recoveryCodesRemaining,
        ...(res.pinSessionPolicy ? { pinSessionPolicy: res.pinSessionPolicy } : {}),
      });
    } catch {
      // Ignore transient fetch failure
    } finally {
      setDevicesLoading(false);
    }
  };

  useEffect(() => {
    void loadDevices();
  }, [adminToken]);

  useEffect(() => {
    if (auth.adminUsername) setUsername(auth.adminUsername);
  }, [auth.adminUsername]);

  const handleSaveAdminAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountError(null);
    if (password.length < 8) {
      setAccountError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setAccountError('Password confirmation does not match.');
      return;
    }
    setAccountBusy(true);
    try {
      const res = await borixApi.saveAdminAccount(
        {
          username: username.trim(),
          password,
          currentPassword: auth.hasAdminAccount ? currentPassword : undefined,
        },
        adminToken
      );
      onAuthUpdated(res.auth);
      setCurrentPassword('');
      setPassword('');
      setConfirmPassword('');
      onNotify(
        auth.hasAdminAccount
          ? 'Admin account credentials updated.'
          : 'Admin account created. Next, pair your authenticator app for 2FA.'
      );
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not save Admin account.');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleStartEnroll = async () => {
    setTotpError(null);
    setTotpBusy(true);
    try {
      const res = await borixApi.startTotpEnrollment(adminToken);
      setQrDataUrl(res.qrDataUrl);
      setManualSecret(res.manualSecret);
      setVerifyCode('');
      setRecoveryCodes(null);
    } catch (err) {
      setTotpError(err instanceof Error ? err.message : 'Could not start 2FA setup.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleVerifyTotpSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpError(null);
    setTotpBusy(true);
    try {
      const res = await borixApi.verifyTotpSetup(
        {
          code: verifyCode.trim(),
          deviceLabel: enrollDeviceLabel.trim() || 'Primary Admin Browser',
        },
        adminToken
      );
      setQrDataUrl(null);
      setManualSecret(null);
      setVerifyCode('');
      setRecoveryCodes(res.recoveryCodes);
      setDevices(res.devices);
      onAuthUpdated(res.auth);
      onNotify(
        res.auth.deviceTrusted
          ? 'Authenticator 2FA activated and this browser is now an authorized device.'
          : 'Authenticator 2FA activated.'
      );
    } catch (err) {
      setTotpError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleManageTotpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpError(null);
    setTotpBusy(true);
    try {
      if (manageMode === 'regenerate') {
        const res = await borixApi.regenerateRecoveryCodes(
          { password: managePassword, totpCode: manageCode.trim() },
          adminToken
        );
        setRecoveryCodes(res.recoveryCodes);
        onAuthUpdated({ recoveryCodesRemaining: res.recoveryCodesRemaining });
        onNotify('Generated 8 fresh single-use recovery codes.');
      } else if (manageMode === 'disable') {
        const res = await borixApi.disableTotp(
          { password: managePassword, code: manageCode.trim() },
          adminToken
        );
        onAuthUpdated(res.auth);
        setRecoveryCodes(null);
        onNotify('Authenticator 2FA cleared. Re-enrollment will be required on next Admin login.');
      }
      setManageMode('none');
      setManagePassword('');
      setManageCode('');
    } catch (err) {
      setTotpError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleSavePinTimeout = async (overridePolicy?: PinSessionPolicy) => {
    setPolicyError(null);
    let nextPolicy: PinSessionPolicy;
    if (overridePolicy) {
      nextPolicy = overridePolicy;
    } else if (timeoutMode === 'never') {
      nextPolicy = {
        mode: 'never',
        durationMinutes: auth.pinSessionPolicy?.durationMinutes ?? 720,
      };
    } else {
      const parsed = Number(customValue);
      if (!Number.isFinite(parsed) || parsed < 1) {
        setPolicyError('Enter a duration of at least 1.');
        return;
      }
      const totalMinutes = toTotalMinutes(parsed, customUnit);
      if (totalMinutes > 525600) {
        setPolicyError('Maximum duration is 365 days.');
        return;
      }
      nextPolicy = { mode: 'duration', durationMinutes: totalMinutes };
    }

    setPolicyBusy(true);
    try {
      const res = await borixApi.updateAccessPolicy({ pinSessionPolicy: nextPolicy }, adminToken);
      syncPolicyState(res.pinSessionPolicy);
      onAuthUpdated({ pinSessionPolicy: res.pinSessionPolicy });
      onNotify(
        res.pinSessionPolicy.mode === 'never'
          ? 'Listener PIN sessions now stay unlocked until locked or revoked.'
          : 'Updated PIN re-entry timeout for authorized devices.'
      );
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : 'Could not save PIN timeout.');
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleTrustCurrentBrowser = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeviceError(null);
    setDeviceBusy(true);
    try {
      const res = await borixApi.trustCurrentDevice(
        trustLabel.trim() || 'Admin Browser',
        adminToken
      );
      setDevices(res.devices);
      setTrustLabel('');
      onAuthUpdated({
        deviceTrusted: true,
        deviceId: res.device.id,
        deviceLabel: res.device.label,
        trustedDeviceCount: res.devices.length,
      });
      onNotify(`Authorized "${res.device.label}" for PIN-only login.`);
    } catch (err) {
      setDeviceError(err instanceof Error ? err.message : 'Could not trust current browser.');
    } finally {
      setDeviceBusy(false);
    }
  };

  const handleRevokeDevice = async (device: TrustedDeviceRecord) => {
    setDeviceError(null);
    setDeviceBusy(true);
    try {
      const res = await borixApi.revokeTrustedDevice(device.id, adminToken);
      setDevices(res.devices);
      onAuthUpdated({
        trustedDeviceCount: res.devices.length,
        ...(device.isCurrent ? { deviceTrusted: false, deviceId: null, deviceLabel: null } : {}),
      });
      onNotify(`Revoked device "${device.label}". It now sees Read-Only Now Playing.`);
    } catch (err) {
      setDeviceError(err instanceof Error ? err.message : 'Could not revoke device.');
    } finally {
      setDeviceBusy(false);
    }
  };

  const copyText = (text: string, kind: 'secret' | 'recovery') => {
    void navigator.clipboard?.writeText(text).then(() => {
      if (kind === 'secret') {
        setCopiedSecret(true);
        setTimeout(() => setCopiedSecret(false), 2000);
      } else {
        setCopiedRecovery(true);
        setTimeout(() => setCopiedRecovery(false), 2000);
      }
    });
  };

  const formatDate = (iso: string) => {
    try {
      return new Date(iso).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    } catch {
      return iso;
    }
  };

  return (
    <div className="space-y-6">
      {/* Row 1: Admin Account + Authenticator App 2FA */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 5 Cols: Admin Account Credentials */}
        <section className="lg:col-span-5 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
          <div className="flex items-start gap-2.5 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <Shield className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Admin Account
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                {auth.hasAdminAccount
                  ? `Signed up as "${auth.adminUsername}". Used with 2FA to authorize new devices remotely.`
                  : 'Create an Admin username and password to enable authenticator 2FA and device approval.'}
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveAdminAccount} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                Admin Username
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={32}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
              />
            </div>

            {auth.hasAdminAccount && (
              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                {auth.hasAdminAccount ? 'New Password (8+ chars)' : 'Password (8+ chars)'}
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                Confirm Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
              />
            </div>

            {accountError && (
              <p className="text-xs font-medium text-red-700 dark:text-red-400">{accountError}</p>
            )}

            <button
              type="submit"
              disabled={accountBusy}
              className="w-full h-10 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              {accountBusy
                ? 'Saving...'
                : auth.hasAdminAccount
                  ? 'Update Admin Account'
                  : 'Create Admin Account'}
            </button>
          </form>
        </section>

        {/* Right 7 Cols: Authenticator App 2FA (TOTP) */}
        <section className="lg:col-span-7 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                  Authenticator App 2FA
                </h2>
                <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                  Pair Google Authenticator, 1Password, Authy, Bitwarden, or Apple Passwords to approve devices remotely.
                </p>
              </div>
            </div>
            <span
              className={`text-xs font-semibold font-mono ${
                auth.totpEnabled
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-[#7A7165] dark:text-[#968C7F]'
              }`}
            >
              {auth.totpEnabled ? '2FA Active' : 'Not Configured'}
            </span>
          </div>

          {!auth.hasAdminAccount ? (
            <p className="text-sm text-[#5E564C] dark:text-[#A99F91] leading-relaxed">
              Create your Admin username and password on the left first, then pair your authenticator app here.
            </p>
          ) : qrDataUrl && manualSecret ? (
            <form onSubmit={handleVerifyTotpSetup} className="space-y-5">
              <div className="flex flex-col sm:flex-row items-start gap-5">
                <div className="p-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white shrink-0">
                  <img
                    src={qrDataUrl}
                    alt="Scan QR code with your authenticator app"
                    className="w-44 h-44 block"
                  />
                </div>
                <div className="space-y-3 min-w-0 flex-1">
                  <p className="text-xs text-[#5E564C] dark:text-[#B5ACA0] leading-relaxed">
                    1. Scan this QR code in your authenticator app, or copy the manual key below.
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] break-all">
                      {manualSecret}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText(manualSecret, 'secret')}
                      aria-label="Copy setup key"
                      className="h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {copiedSecret ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedSecret ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="text-xs text-[#5E564C] dark:text-[#B5ACA0] leading-relaxed">
                    2. Name this browser and enter the live 6-digit code to activate 2FA and authorize this device automatically.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Name This Device
                  </label>
                  <input
                    type="text"
                    maxLength={60}
                    value={enrollDeviceLabel}
                    onChange={(e) => setEnrollDeviceLabel(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    6-Digit Code *
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    maxLength={6}
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="123456"
                    className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums tracking-[0.25em] text-sm text-[#1C1917] dark:text-[#F5F1EA]"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="submit"
                    disabled={totpBusy}
                    className="w-full h-10 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {totpBusy ? 'Verifying...' : 'Activate 2FA'}
                  </button>
                </div>
              </div>
            </form>
          ) : auth.totpEnabled ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#5E564C] dark:text-[#A99F91]">
                <span>
                  Authenticator 2FA is active for{' '}
                  <strong className="text-[#1C1917] dark:text-[#F5F1EA]">{auth.adminUsername}</strong>
                  <span className="mx-2" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{auth.recoveryCodesRemaining}</span> recovery codes remaining
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTotpError(null);
                      setManageMode(manageMode === 'regenerate' ? 'none' : 'regenerate');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] cursor-pointer"
                  >
                    New Recovery Codes
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTotpError(null);
                      setManageMode(manageMode === 'disable' ? 'none' : 'disable');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-red-700 dark:text-red-400 cursor-pointer"
                  >
                    Disable 2FA
                  </button>
                </div>
              </div>

              {manageMode !== 'none' && (
                <form
                  onSubmit={handleManageTotpSubmit}
                  className="p-4 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/60 dark:bg-[#141210] space-y-3"
                >
                  <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                    {manageMode === 'regenerate'
                      ? 'Verify password and 2FA code to replace your recovery codes'
                      : 'Verify password and 2FA code to turn off Authenticator 2FA'}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="password"
                      required
                      value={managePassword}
                      onChange={(e) => setManagePassword(e.target.value)}
                      placeholder="Admin password"
                      className="h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                    />
                    <input
                      type="text"
                      required
                      maxLength={16}
                      value={manageCode}
                      onChange={(e) => setManageCode(e.target.value.toUpperCase())}
                      placeholder="6-digit code"
                      className="h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] font-mono tabular-nums text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setManageMode('none')}
                      className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs text-[#6B6257] dark:text-[#A1978A] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={totpBusy}
                      className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      {totpBusy ? 'Working...' : 'Confirm'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-[#5E564C] dark:text-[#A99F91] leading-relaxed">
                Enabling Authenticator 2FA lets you expose BORIX remotely over HTTPS safely: new devices only see Read-Only Now Playing until you approve them with your Admin password and 6-digit code.
              </p>
              <button
                type="button"
                disabled={totpBusy}
                onClick={() => void handleStartEnroll()}
                className="h-10 px-5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                <span>{totpBusy ? 'Preparing QR Code...' : 'Set Up Authenticator 2FA'}</span>
              </button>
            </div>
          )}

          {totpError && (
            <p className="text-xs font-medium text-red-700 dark:text-red-400">{totpError}</p>
          )}

          {/* One-Time Recovery Codes Display */}
          {recoveryCodes && recoveryCodes.length > 0 && (
            <div className="p-4 rounded-lg border border-amber-600/40 dark:border-amber-400/35 bg-amber-50/70 dark:bg-amber-950/20 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                  Save Your One-Time Recovery Codes (Shown Once)
                </p>
                <button
                  type="button"
                  onClick={() => copyText(recoveryCodes.join('\n'), 'recovery')}
                  className="px-2.5 py-1 rounded border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedRecovery ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedRecovery ? 'Copied' : 'Copy All'}</span>
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {recoveryCodes.map((code) => (
                  <code
                    key={code}
                    className="px-2.5 py-1.5 rounded bg-white dark:bg-[#141210] border border-[#DFD8CA] dark:border-[#2E2924] font-mono tabular-nums text-xs text-center text-[#1C1917] dark:text-[#F5F1EA]"
                  >
                    {code}
                  </code>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Row 2: Authorized Trusted Devices Registry */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
          <div className="flex items-start gap-2.5">
            <Smartphone className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
                Authorized Devices ({devices.length})
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Authorized devices can log in with a PIN only and stay trusted until you revoke them here.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadDevices()}
            disabled={devicesLoading}
            className="px-3.5 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${devicesLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Always-Enforced Device Authorization Notice */}
        <div className="flex items-start gap-3 p-4 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/60 dark:bg-[#141210]">
          <Lock className="w-4 h-4 mt-0.5 text-amber-700 dark:text-amber-400 shrink-0" />
          <div>
            <span className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
              PIN login is always restricted to authorized devices
            </span>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5 leading-relaxed">
              Unrecognized browsers only see Read-Only Now Playing with Admin Sign In. Administrators can log in on any device using username, password, and 2FA, then authorize that browser below.
            </p>
          </div>
        </div>

        {/* Quick Trust Current Browser (if Admin browser isn't trusted yet) */}
        {!auth.deviceTrusted && (
          <form
            onSubmit={handleTrustCurrentBrowser}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 p-4 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/40 dark:bg-[#141210]"
          >
            <input
              type="text"
              maxLength={60}
              value={trustLabel}
              onChange={(e) => setTrustLabel(e.target.value)}
              placeholder="Name this browser (e.g. Boris MacBook)"
              className="flex-1 h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-xs text-[#1C1917] dark:text-[#F5F1EA]"
            />
            <button
              type="submit"
              disabled={deviceBusy}
              className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              Authorize This Browser
            </button>
          </form>
        )}

        {deviceError && (
          <p className="text-xs font-medium text-red-700 dark:text-red-400">{deviceError}</p>
        )}

        {/* Device List */}
        {devices.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#6B6257] dark:text-[#A1978A]">
            No devices authorized yet. Activating 2FA automatically trusts this browser, and new phones/tablets can be approved via Authorize This Device.
          </p>
        ) : (
          <div className="divide-y divide-[#EAE4D8] dark:divide-[#28231E]">
            {devices.map((device) => (
              <div
                key={device.id}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA] truncate">
                      {device.label}
                    </span>
                    {device.isCurrent && (
                      <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                        · This Device
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#6B6257] dark:text-[#9A9083] font-mono tabular-nums">
                    <span>{device.platform}</span>
                    <span aria-hidden="true">·</span>
                    <span>Approved {formatDate(device.authorizedAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Last seen {formatDate(device.lastSeenAt)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={deviceBusy}
                  onClick={() => void handleRevokeDevice(device)}
                  className="px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#6B6257] dark:text-[#A89F92] hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/40 flex items-center gap-1.5 self-start sm:self-center whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Revoke</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Row 3: PIN Re-Entry Session Timeout */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
        <div className="flex items-start gap-2.5 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
          <Clock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
              PIN Session Timeout
            </h2>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
              Choose how long authorized devices stay unlocked before listeners must enter a PIN again. Admin sessions always expire after 12 hours and require 2FA.
            </p>
          </div>
        </div>

        {/* Presets + Never Expire */}
        <div className="flex flex-wrap items-center gap-2">
          {TIMEOUT_PRESETS.map((preset) => {
            const active =
              timeoutMode === 'duration' &&
              toTotalMinutes(Number(customValue) || 0, customUnit) === preset.minutes;
            return (
              <button
                key={preset.label}
                type="button"
                disabled={policyBusy}
                onClick={() => {
                  const split = splitDurationMinutes(preset.minutes);
                  setTimeoutMode('duration');
                  setCustomValue(String(split.value));
                  setCustomUnit(split.unit);
                  void handleSavePinTimeout({ mode: 'duration', durationMinutes: preset.minutes });
                }}
                className={`h-9 px-3.5 rounded-lg border text-xs font-mono font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'border-amber-600 dark:border-amber-400 bg-amber-600 dark:bg-amber-500 text-white dark:text-[#141210]'
                    : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60'
                }`}
              >
                {preset.label}
              </button>
            );
          })}

          <button
            type="button"
            disabled={policyBusy}
            onClick={() => {
              setTimeoutMode('never');
              void handleSavePinTimeout({
                mode: 'never',
                durationMinutes: auth.pinSessionPolicy?.durationMinutes ?? 720,
              });
            }}
            className={`h-9 px-3.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
              timeoutMode === 'never'
                ? 'border-amber-600 dark:border-amber-400 bg-amber-600 dark:bg-amber-500 text-white dark:text-[#141210]'
                : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60'
            }`}
          >
            Never Expire
          </button>
        </div>

        {/* Custom Duration Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setTimeoutMode('duration');
            const parsed = Number(customValue);
            const totalMinutes = toTotalMinutes(parsed, customUnit);
            void handleSavePinTimeout({ mode: 'duration', durationMinutes: totalMinutes });
          }}
          className="flex flex-col sm:flex-row sm:items-end gap-3 pt-1"
        >
          <div className="sm:w-32">
            <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
              Custom Duration
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={customValue}
              disabled={timeoutMode === 'never'}
              onChange={(e) => {
                setTimeoutMode('duration');
                setCustomValue(e.target.value);
              }}
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-sm text-[#1C1917] dark:text-[#F5F1EA] disabled:opacity-45"
            />
          </div>
          <div className="sm:w-36">
            <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
              Unit
            </label>
            <select
              value={customUnit}
              disabled={timeoutMode === 'never'}
              onChange={(e) => {
                setTimeoutMode('duration');
                setCustomUnit(e.target.value as DurationUnit);
              }}
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] disabled:opacity-45"
            >
              <option value="minutes">Minutes</option>
              <option value="hours">Hours</option>
              <option value="days">Days</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={policyBusy}
            className="h-10 px-5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold whitespace-nowrap disabled:opacity-50 cursor-pointer"
          >
            {policyBusy ? 'Saving...' : 'Save Custom Timeout'}
          </button>
        </form>

        {policyError && (
          <p className="text-xs font-medium text-red-700 dark:text-red-400">{policyError}</p>
        )}

        <p className="text-xs text-[#6B6257] dark:text-[#A1978A] pt-2 border-t border-[#EAE4D8] dark:border-[#2A2520]">
          Current policy: <strong className="text-[#1C1917] dark:text-[#F5F1EA]">{formatPolicySummary(auth.pinSessionPolicy ?? { mode: 'duration', durationMinutes: 720 })}</strong>
        </p>
      </section>
    </div>
  );
};
