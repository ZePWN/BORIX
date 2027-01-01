import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, RotateCcw, Save } from 'lucide-react';
import type { SpotifyOAuthConfigPublic, SpotifyOAuthStatus } from '../shared/types';
import { borixApi } from '../lib/api';

interface SpotifyCredentialsCardProps {
  adminToken: string | null;
  onSpotifyOAuthChanged: (next: SpotifyOAuthStatus) => void;
  onNotify: (message: string) => void;
}

function previewNormalizedRedirectUrl(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    if (parsed.username || parsed.password || parsed.hash || parsed.search) return fallback;
    if (parsed.pathname === '/' || parsed.pathname === '') {
      parsed.pathname = '/auth/callback';
    } else {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

export const SpotifyCredentialsCard: React.FC<SpotifyCredentialsCardProps> = ({
  adminToken,
  onSpotifyOAuthChanged,
  onNotify,
}) => {
  const [config, setConfig] = useState<SpotifyOAuthConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const [clientIdInput, setClientIdInput] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [redirectUrlInput, setRedirectUrlInput] = useState('');

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await borixApi.getSpotifyOAuthConfig(adminToken);
      setConfig(res.config);
      setClientIdInput(res.config.backofficeClientId);
      setRedirectUrlInput(res.config.redirectUrl);
      setClientSecretInput('');
      onSpotifyOAuthChanged(res.spotifyOAuth);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not load Spotify API credential settings.'
      );
    } finally {
      setLoading(false);
    }
  }, [adminToken, onSpotifyOAuthChanged]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const currentOriginCallback = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return `${window.location.origin}/auth/callback`;
  }, []);

  const effectiveRedirectPreview = useMemo(() => {
    const fallback = config?.fallbackRedirectUri || currentOriginCallback || 'http://localhost:3000/auth/callback';
    return previewNormalizedRedirectUrl(redirectUrlInput, fallback);
  }, [config?.fallbackRedirectUri, currentOriginCallback, redirectUrlInput]);

  const handleCopyRedirectUri = async () => {
    if (!effectiveRedirectPreview) return;
    try {
      await navigator.clipboard.writeText(effectiveRedirectPreview);
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      onNotify('Copy failed — please copy the Redirect URI manually.');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload: {
        clientId: string;
        redirectUrl: string;
        clientSecret?: string;
      } = {
        clientId: clientIdInput.trim(),
        redirectUrl: redirectUrlInput.trim(),
      };
      // Write-only: only send clientSecret when the admin enters a new value.
      // Leaving it blank preserves any previously saved encrypted secret.
      if (clientSecretInput.trim().length > 0) {
        payload.clientSecret = clientSecretInput.trim();
      }

      const res = await borixApi.saveSpotifyOAuthConfig(payload, adminToken);
      setConfig(res.config);
      setClientIdInput(res.config.backofficeClientId);
      setRedirectUrlInput(res.config.redirectUrl);
      setClientSecretInput('');
      setConfirmClear(false);
      onSpotifyOAuthChanged(res.spotifyOAuth);
      onNotify('Spotify API credentials saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Spotify API credentials.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearOverrides = async () => {
    setError(null);
    setClearing(true);
    try {
      const res = await borixApi.clearSpotifyOAuthConfig(adminToken);
      setConfig(res.config);
      setClientIdInput(res.config.backofficeClientId);
      setRedirectUrlInput(res.config.redirectUrl);
      setClientSecretInput('');
      setConfirmClear(false);
      onSpotifyOAuthChanged(res.spotifyOAuth);
      onNotify('Cleared Back-Office Spotify API overrides — using server .env fallback.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear Spotify API overrides.');
    } finally {
      setClearing(false);
    }
  };

  const clientIdSourceLabel =
    config?.clientIdSource === 'backoffice'
      ? 'Back-Office override'
      : config?.clientIdSource === 'env'
        ? 'Server .env'
        : 'Not set';

  const clientSecretSourceLabel =
    config?.clientSecretSource === 'backoffice'
      ? 'Saved (encrypted · write-only)'
      : config?.clientSecretSource === 'env'
        ? 'Server .env (hidden)'
        : 'Not set';

  const redirectSourceLabel =
    config?.redirectUrlSource === 'backoffice'
      ? 'Back-Office override'
      : config?.redirectUrlSource === 'env'
        ? 'Server .env (APP_URL)'
        : 'Default';

  const showUseCurrentOrigin =
    Boolean(currentOriginCallback) &&
    redirectUrlInput.trim() !== currentOriginCallback &&
    effectiveRedirectPreview !== currentOriginCallback;

  return (
    <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#EAE4D8] dark:border-[#2A2520]">
        <div>
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-600 dark:text-amber-500 shrink-0" />
            <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
              Spotify Developer API Credentials
            </h2>
          </div>
          <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-1">
            Keys saved here override server <code className="font-mono">.env</code> values immediately without a restart. The Client Secret is encrypted at rest and never sent back to the browser.
          </p>
        </div>

        <div className="text-xs font-medium shrink-0 sm:text-right">
          {loading ? (
            <span className="text-[#6B6257] dark:text-[#A1978A]">Loading...</span>
          ) : config?.configured ? (
            <span className="text-emerald-700 dark:text-emerald-400">Ready to connect</span>
          ) : (
            <span className="text-amber-700 dark:text-amber-400">Credentials required</span>
          )}
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Client ID */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label
                htmlFor="borix-spotify-client-id"
                className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
              >
                Client ID
              </label>
              <span
                className={`text-[11px] font-medium ${
                  config?.clientIdSource === 'backoffice'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-[#6B6257] dark:text-[#9A9083]'
                }`}
              >
                {clientIdSourceLabel}
              </span>
            </div>
            <input
              id="borix-spotify-client-id"
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={128}
              value={clientIdInput}
              onChange={(e) => setClientIdInput(e.target.value)}
              disabled={loading || saving || clearing}
              placeholder={
                config?.clientIdSource === 'env' && config.clientId
                  ? `Server .env active (${config.clientId.slice(0, 8)}…) — enter to override`
                  : 'Paste Spotify Client ID'
              }
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] placeholder:text-[#8C8275] dark:placeholder:text-[#6E665C] disabled:opacity-60"
            />
          </div>

          {/* Client Secret (Masked & Write-Only) */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label
                htmlFor="borix-spotify-client-secret"
                className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
              >
                Client Secret
              </label>
              <span
                className={`text-[11px] font-medium ${
                  config?.clientSecretSource === 'backoffice'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-[#6B6257] dark:text-[#9A9083]'
                }`}
              >
                {clientSecretSourceLabel}
              </span>
            </div>
            <input
              id="borix-spotify-client-secret"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              maxLength={256}
              value={clientSecretInput}
              onChange={(e) => setClientSecretInput(e.target.value)}
              disabled={loading || saving || clearing}
              placeholder={
                config?.hasBackofficeClientSecret
                  ? 'Leave blank to keep saved secret'
                  : config?.clientSecretSource === 'env'
                    ? 'Using server .env — enter to override'
                    : 'Paste Spotify Client Secret'
              }
              className="w-full h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] placeholder:text-[#8C8275] dark:placeholder:text-[#6E665C] disabled:opacity-60"
            />
          </div>
        </div>

        {/* Redirect URL */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="borix-spotify-redirect-url"
              className="block text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0]"
            >
              Redirect URL <span className="font-normal text-[#8C8275] dark:text-[#7E756B]">(Optional)</span>
            </label>
            <span
              className={`text-[11px] font-medium ${
                config?.redirectUrlSource === 'backoffice'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-[#6B6257] dark:text-[#9A9083]'
              }`}
            >
              {redirectSourceLabel}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="borix-spotify-redirect-url"
              type="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={512}
              value={redirectUrlInput}
              onChange={(e) => setRedirectUrlInput(e.target.value)}
              disabled={loading || saving || clearing}
              placeholder={config?.fallbackRedirectUri || 'https://your-borix-host/auth/callback'}
              className="flex-1 h-10 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] placeholder:text-[#8C8275] dark:placeholder:text-[#6E665C] disabled:opacity-60"
            />
            {showUseCurrentOrigin && (
              <button
                type="button"
                onClick={() => setRedirectUrlInput(currentOriginCallback)}
                disabled={loading || saving || clearing}
                className="h-10 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-500/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-50"
              >
                Use this URL
              </button>
            )}
          </div>

          {/* Active Callback URI Copy Box */}
          <div className="rounded-lg border border-[#EAE4D8] dark:border-[#2A2520] bg-[#FAF8F4] dark:bg-[#141210] px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#6B6257] dark:text-[#9A9083]">
                Effective Redirect URI — add this exact URL in your Spotify Developer Dashboard
              </div>
              <div className="font-mono text-xs text-[#1C1917] dark:text-[#F5F1EA] truncate mt-0.5 select-all">
                {effectiveRedirectPreview}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyRedirectUri()}
              className="h-8 px-3 rounded-md border border-[#DFD8CA] dark:border-[#322C26] bg-white dark:bg-[#1C1916] hover:border-amber-600/60 dark:hover:border-amber-500/60 text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center transition-colors cursor-pointer"
            >
              {copiedUri ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy URI</span>
                </>
              )}
            </button>
          </div>
        </div>

        {error && (
          <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={loading || saving || clearing}
              className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Credentials'}</span>
            </button>

            {config?.hasBackofficeOverrides && !confirmClear && (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                disabled={loading || saving || clearing}
                className="h-9 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:border-red-500/60 hover:text-red-700 dark:hover:text-red-400 text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset to .env</span>
              </button>
            )}

            {config?.hasBackofficeOverrides && confirmClear && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleClearOverrides()}
                  disabled={clearing}
                  className="h-9 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {clearing ? 'Clearing...' : 'Confirm Reset'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  disabled={clearing}
                  className="h-9 px-3 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] hover:text-[#1C1917] dark:hover:text-[#F5F1EA] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <p className="text-[11px] text-[#7A7166] dark:text-[#8E8478]">
            Leave Client Secret blank when updating Client ID or Redirect URL to keep your existing saved secret.
          </p>
        </div>
      </form>
    </section>
  );
};
