import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, ShieldCheck, Smartphone, X } from 'lucide-react';
import type { AdminAuthStatus } from '../shared/types';
import { borixApi } from '../lib/api';

type ModalStep = 'setup_account' | 'login' | 'setup_2fa' | 'recovery_codes';

interface AdminAuthModalProps {
  open: boolean;
  auth: AdminAuthStatus;
  initialPendingToken?: string | null;
  onClose: () => void;
  onAuthenticated: (result: { token: string; auth: AdminAuthStatus; authorizedDeviceLabel?: string | null }) => void;
  onPendingToken?: (token: string, auth: AdminAuthStatus) => void;
}

export const AdminAuthModal: React.FC<AdminAuthModalProps> = ({
  open,
  auth,
  initialPendingToken = null,
  onClose,
  onAuthenticated,
  onPendingToken,
}) => {
  const resolveInitialStep = (): ModalStep => {
    if (initialPendingToken || auth.pending2faSetup) return 'setup_2fa';
    if (auth.requiresAdminSetup) return 'setup_account';
    return 'login';
  };

  const [step, setStep] = useState<ModalStep>(resolveInitialStep);
  const [pendingToken, setPendingToken] = useState<string | null>(initialPendingToken);

  // Setup / Login form state
  const [legacyPin, setLegacyPin] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');

  // Mandatory 2FA QR enrollment state
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [authorizeThisDevice, setAuthorizeThisDevice] = useState(true);
  const [deviceLabel, setDeviceLabel] = useState('');
  const [enrollLoading, setEnrollLoading] = useState(false);

  // Completed recovery codes
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [completedResult, setCompletedResult] = useState<{
    token: string;
    auth: AdminAuthStatus;
    authorizedDeviceLabel?: string | null;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enrollRetryNonce, setEnrollRetryNonce] = useState(0);
  const wasOpenRef = useRef(false);

  // Reset modal state only when opening (not mid-flow when auth/pendingToken updates)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setError(null);
    setPassword('');
    setConfirmPassword('');
    setTotpCode('');
    setLegacyPin('');
    setVerifyCode('');
    setRecoveryCodes([]);
    setCompletedResult(null);
    setQrDataUrl(null);
    setManualSecret(null);
    setEnrollLoading(false);
    setEnrollRetryNonce(0);
    setUsername('');
    const nextPending = initialPendingToken;
    setPendingToken(nextPending);
    if (nextPending || auth.pending2faSetup) {
      setStep('setup_2fa');
    } else if (auth.requiresAdminSetup) {
      setStep('setup_account');
    } else {
      setStep('login');
    }
  }, [open, auth.requiresAdminSetup, auth.pending2faSetup, initialPendingToken]);

  const canEnroll2fa = Boolean(pendingToken || auth.pending2faSetup);

  // Auto-load QR code when entering mandatory 2FA setup step.
  // Intentionally omits enrollLoading from deps so setEnrollLoading(true) never cancels the in-flight request.
  useEffect(() => {
    if (!open || step !== 'setup_2fa' || !canEnroll2fa || qrDataUrl) return;
    let cancelled = false;
    setEnrollLoading(true);
    setError(null);
    borixApi
      .startTotpEnrollment(pendingToken ?? undefined)
      .then((res) => {
        if (cancelled) return;
        setQrDataUrl(res.qrDataUrl);
        setManualSecret(res.manualSecret);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not start 2FA enrollment.');
      })
      .finally(() => {
        if (!cancelled) setEnrollLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, pendingToken, canEnroll2fa, qrDataUrl, enrollRetryNonce]);

  if (!open) return null;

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

  const handleSetupAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password confirmation does not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await borixApi.setupAdminAccount({
        username: username.trim(),
        password,
        legacyPin: auth.requiresLegacyPinClaim ? legacyPin.trim() : undefined,
      });
      setPassword('');
      setConfirmPassword('');
      setLegacyPin('');
      setPendingToken(res.token);
      onPendingToken?.(res.token, res.auth);
      setStep('setup_2fa');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create Admin account.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await borixApi.loginAdmin({
        username: username.trim(),
        password,
        code: auth.requiresTotpSetup ? undefined : totpCode.trim(),
      });
      setPassword('');
      setTotpCode('');
      if (res.requiresTotpSetup) {
        setPendingToken(res.token);
        onPendingToken?.(res.token, res.auth);
        setStep('setup_2fa');
        return;
      }
      onAuthenticated({ token: res.token, auth: res.auth });
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Admin sign-in failed.';
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleVerify2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingToken && !auth.pending2faSetup) {
      setError('Setup session expired. Sign in again to finish 2FA setup.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await borixApi.verifyTotpSetup(
        {
          code: verifyCode.trim(),
          deviceLabel: deviceLabel.trim(),
          authorizeDevice: authorizeThisDevice,
        },
        pendingToken ?? undefined
      );
      setVerifyCode('');
      setRecoveryCodes(res.recoveryCodes);
      setCompletedResult({
        token: res.token || pendingToken || '',
        auth: res.auth,
        authorizedDeviceLabel: authorizeThisDevice ? res.device?.label ?? null : null,
      });
      setStep('recovery_codes');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid 6-digit authenticator code.');
    } finally {
      setBusy(false);
    }
  };

  const handleFinishSetup = () => {
    if (completedResult) {
      onAuthenticated(completedResult);
    }
    onClose();
  };

  const heading =
    step === 'setup_account'
      ? 'Set Up Admin Account'
      : step === 'setup_2fa'
        ? 'Mandatory 2FA Setup'
        : step === 'recovery_codes'
          ? 'Save Recovery Codes'
          : 'Admin Sign In';

  const subtitle =
    step === 'setup_account'
      ? 'Create your administrator credentials. 2FA setup follows next.'
      : step === 'setup_2fa'
        ? 'Pair an authenticator app before unlocking Back-Office or controls.'
        : step === 'recovery_codes'
          ? 'Store these single-use backup codes somewhere safe (shown once).'
          : auth.requiresTotpSetup
            ? 'Enter your username and password to complete mandatory 2FA setup.'
            : 'Sign in from any device with your Admin account and authenticator code.';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="borix-admin-auth-heading"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto"
    >
      <div className="w-full max-w-md rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5 shadow-xl my-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
              {step === 'setup_2fa' || step === 'recovery_codes' ? (
                <ShieldCheck className="w-4 h-4" />
              ) : (
                <KeyRound className="w-4 h-4" />
              )}
            </div>
            <div>
              <h2
                id="borix-admin-auth-heading"
                className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]"
              >
                {heading}
              </h2>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A]">{subtitle}</p>
            </div>
          </div>
          {step !== 'recovery_codes' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Admin sign-in dialog"
              className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* STEP 1: First-Time Admin Account Creation */}
        {step === 'setup_account' && (
          <form onSubmit={handleSetupAccount} className="space-y-4">
            {auth.requiresLegacyPinClaim && (
              <div className="p-3.5 rounded-lg border border-amber-600/35 dark:border-amber-400/30 bg-amber-50/70 dark:bg-amber-950/20 space-y-2">
                <p className="text-xs text-[#5E564C] dark:text-[#B5ACA0] leading-relaxed">
                  An older Admin PIN is configured on this <span className="font-extrabold uppercase tracking-[0.06em]">BORIX</span> install. Enter it once to verify ownership.
                </p>
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  maxLength={8}
                  value={legacyPin}
                  onChange={(e) => setLegacyPin(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="Existing Admin PIN"
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#141210] font-mono tabular-nums tracking-[0.25em] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                Admin Username
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={32}
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Choose a username"
                className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Password (8+ chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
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
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>
            </div>

            {error && <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Creating...' : 'Continue to 2FA Setup'}
              </button>
            </div>
          </form>
        )}

        {/* STEP 2: Standard Universal Admin Login */}
        {step === 'login' && (
          <form onSubmit={handleAdminLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                Admin Username
              </label>
              <input
                type="text"
                required
                autoFocus
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                Admin Password
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
              />
            </div>

            {!auth.requiresTotpSetup && (
              <div>
                <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                  Authenticator 6-Digit Code (or Recovery Code)
                </label>
                <input
                  type="text"
                  required
                  inputMode="text"
                  autoComplete="one-time-code"
                  maxLength={16}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.toUpperCase())}
                  placeholder="123456"
                  className="w-full h-11 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-base tracking-[0.25em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                />
              </div>
            )}

            {error && <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {busy
                  ? 'Signing in...'
                  : auth.requiresTotpSetup
                    ? 'Continue to 2FA Setup'
                    : 'Sign In as Admin'}
              </button>
            </div>
          </form>
        )}

        {/* STEP 3: Mandatory 2FA QR Enrollment */}
        {step === 'setup_2fa' && (
          <form onSubmit={handleVerify2fa} className="space-y-4">
            {enrollLoading || !qrDataUrl ? (
              <div className="py-10 text-center space-y-3">
                <p
                  className={`text-xs ${
                    error
                      ? 'font-medium text-red-700 dark:text-red-400'
                      : 'text-[#6B6257] dark:text-[#A1978A]'
                  }`}
                >
                  {error ? error : 'Preparing authenticator QR code...'}
                </p>
                {error && !enrollLoading && (
                  <button
                    type="button"
                    onClick={() => setEnrollRetryNonce((n) => n + 1)}
                    className="h-9 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 cursor-pointer transition-colors"
                  >
                    Try Again
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
                  <div className="p-2.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white shrink-0">
                    <img
                      src={qrDataUrl}
                      alt="Scan QR code with your authenticator app"
                      className="w-36 h-36 block"
                    />
                  </div>
                  <div className="space-y-2 min-w-0 flex-1">
                    <p className="text-xs text-[#5E564C] dark:text-[#B5ACA0] leading-relaxed">
                      Scan with Google Authenticator, 1Password, Authy, Bitwarden, or Apple Passwords.
                    </p>
                    {manualSecret && (
                      <div className="flex items-center gap-1.5">
                        <code className="flex-1 px-2.5 py-1.5 rounded border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-[11px] text-[#1C1917] dark:text-[#F5F1EA] break-all">
                          {manualSecret}
                        </code>
                        <button
                          type="button"
                          onClick={() => copyText(manualSecret, 'secret')}
                          aria-label="Copy setup key"
                          className="h-8 px-2.5 rounded border border-[#DFD8CA] dark:border-[#2E2924] text-xs text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          {copiedSecret ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] mb-1">
                    Enter 6-Digit Verification Code *
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    inputMode="numeric"
                    maxLength={6}
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="123456"
                    className="w-full h-11 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-base tracking-[0.3em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
                  />
                </div>

                {!auth.deviceTrusted && (
                  <div className="p-3 rounded-lg border border-[#E6DFD3] dark:border-[#2C2722] bg-[#F7F4EE]/60 dark:bg-[#141210] space-y-2.5">
                    <label className="flex items-center gap-2.5 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={authorizeThisDevice}
                        onChange={(e) => setAuthorizeThisDevice(e.target.checked)}
                        className="w-4 h-4 accent-amber-600"
                      />
                      <Smartphone className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                      <span>Authorize this device for listener PIN login</span>
                    </label>
                    {authorizeThisDevice && (
                      <input
                        type="text"
                        maxLength={60}
                        value={deviceLabel}
                        onChange={(e) => setDeviceLabel(e.target.value)}
                        placeholder="Device name (e.g. Primary Admin Laptop)"
                        className="w-full h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-xs text-[#1C1917] dark:text-[#F5F1EA]"
                      />
                    )}
                  </div>
                )}

                {error && <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>}

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={busy || verifyCode.length < 6}
                    className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {busy ? 'Verifying...' : 'Activate 2FA & Unlock'}
                  </button>
                </div>
              </>
            )}
          </form>
        )}

        {/* STEP 4: One-Time Recovery Codes */}
        {step === 'recovery_codes' && (
          <div className="space-y-4">
            <div className="p-4 rounded-lg border border-amber-600/40 dark:border-amber-400/35 bg-amber-50/70 dark:bg-amber-950/20 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                  8 Single-Use Recovery Codes
                </p>
                <button
                  type="button"
                  onClick={() => copyText(recoveryCodes.join('\n'), 'recovery')}
                  className="px-2.5 py-1 rounded border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedRecovery ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedRecovery ? 'Copied' : 'Copy All'}</span>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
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

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleFinishSetup}
                className="px-5 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold cursor-pointer"
              >
                Continue to BORIX
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
