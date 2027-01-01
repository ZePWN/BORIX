import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Globe, ListMusic, Monitor, SlidersHorizontal } from 'lucide-react';
import type { KioskConfig, KioskStyle } from '../shared/types';
import { borixApi } from '../lib/api';

interface KioskSettingsTabProps {
  config: KioskConfig;
  adminToken: string | null;
  onConfigUpdated: (next: KioskConfig) => void;
  onNotify: (message: string) => void;
}

const STYLE_OPTIONS: Array<{
  id: KioskStyle;
  label: string;
  description: string;
}> = [
  {
    id: 'faceplate',
    label: 'Black-Glass Faceplate',
    description: 'Matches the main BORIX receiver bezel with side-by-side art, EQ, and progress bar.',
  },
  {
    id: 'kenburns',
    label: 'Full-Bleed Ken Burns',
    description: 'Edge-to-edge album artwork slowly panning and zooming behind crisp track typography.',
  },
  {
    id: 'large_art',
    label: 'Large Album Art Showcase',
    description: 'Oversized gallery-framed cover art paired cleanly with bold typography and optional EQ.',
  },
  {
    id: 'vinyl',
    label: 'Spinning Vinyl Sleeve',
    description: 'Square record sleeve with a spinning vinyl disc and live artwork center label.',
  },
];

function StyleWireframe({ style }: { style: KioskStyle }) {
  if (style === 'kenburns') {
    return (
      <div className="relative h-24 rounded-lg overflow-hidden border border-[#2D2722] bg-gradient-to-br from-amber-900/60 via-[#1E1915] to-[#0B0A09] p-3 flex flex-col justify-end gap-1.5">
        <div className="w-16 h-1.5 rounded-full bg-[#F4D57D]/70" />
        <div className="w-28 h-2.5 rounded-sm bg-[#F5F1EA]/90" />
        <div className="flex items-end justify-between gap-2 pt-0.5">
          <div className="w-20 h-1.5 rounded-full bg-white/40" />
          <div className="flex items-end gap-0.5 h-5">
            {[45, 80, 60, 95, 50, 75].map((h, i) => (
              <span
                key={i}
                style={{ height: `${h}%` }}
                className="w-1.5 rounded-[1px] bg-[#67E8F9]/75"
              />
            ))}
          </div>
        </div>
        <div className="h-1 w-full rounded-full bg-white/15 overflow-hidden">
          <div className="h-full w-3/5 bg-[#F4D57D]/85" />
        </div>
      </div>
    );
  }

  if (style === 'large_art') {
    return (
      <div className="h-24 rounded-lg border border-[#DFD8CA] dark:border-[#2D2722] bg-[#F7F4EE] dark:bg-[#141210] p-3 flex items-center gap-3">
        <div className="w-16 h-16 rounded-md bg-gradient-to-br from-amber-600/50 via-stone-700 to-[#141210] border border-[#2D2722]/40 shrink-0" />
        <div className="flex-1 space-y-1.5">
          <div className="w-12 h-1.5 rounded-full bg-amber-600/70 dark:bg-[#F4D57D]/70" />
          <div className="w-24 h-2.5 rounded-sm bg-[#1C1917]/80 dark:bg-[#F5F1EA]/85" />
          <div className="w-16 h-1.5 rounded-full bg-[#6B6257]/50 dark:bg-white/30" />
          <div className="h-3 rounded bg-[#0B0A09] px-1 flex items-end gap-0.5 py-0.5 mt-1">
            {[40, 75, 55, 90, 65, 80, 50, 70].map((h, i) => (
              <span
                key={i}
                style={{ height: `${h}%` }}
                className="flex-1 rounded-[0.5px] bg-[#F4D57D]/80"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (style === 'vinyl') {
    return (
      <div className="h-24 rounded-lg border border-[#DFD8CA] dark:border-[#2D2722] bg-[#F7F4EE] dark:bg-[#141210] p-3 flex items-center gap-3">
        <div className="relative w-20 h-16 shrink-0 flex items-center">
          <div className="absolute right-0 w-14 h-14 rounded-full bg-[#0B0A09] border border-white/15 flex items-center justify-center">
            <div className="w-5 h-5 rounded-full bg-amber-500/70 border border-[#0B0A09]" />
          </div>
          <div className="relative z-10 w-15 h-15 rounded-md bg-gradient-to-br from-amber-600/55 via-stone-700 to-[#141210] border border-[#2D2722]/60 shadow-md" />
        </div>
        <div className="flex-1 space-y-1.5">
          <div className="w-10 h-1.5 rounded-full bg-amber-600/70 dark:bg-[#F4D57D]/70" />
          <div className="w-20 h-2.5 rounded-sm bg-[#1C1917]/80 dark:bg-[#F5F1EA]/85" />
          <div className="w-14 h-1.5 rounded-full bg-[#6B6257]/50 dark:bg-white/30" />
          <div className="h-1 w-full rounded-full bg-[#DFD8CA] dark:bg-white/15 overflow-hidden">
            <div className="h-full w-1/2 bg-amber-600 dark:bg-[#F4D57D]" />
          </div>
        </div>
      </div>
    );
  }

  // Default: Black-Glass Faceplate
  return (
    <div className="h-24 rounded-lg border border-[#2D2722] bg-[#0B0A09] p-2.5 flex flex-col justify-between">
      <div className="flex-1 flex items-center gap-2.5">
        <div className="w-12 h-12 rounded bg-gradient-to-br from-amber-500/45 via-stone-700 to-[#141210] border border-white/10 shrink-0" />
        <div className="flex-1 space-y-1">
          <div className="w-10 h-1 rounded-full bg-[#F4D57D]/75" />
          <div className="w-16 h-2 rounded-sm bg-[#F5F1EA]/90" />
          <div className="w-12 h-1 rounded-full bg-white/30" />
        </div>
        <span className="w-px h-10 bg-white/15" />
        <div className="w-14 h-10 flex items-end gap-0.5 pb-1">
          {[50, 85, 65, 95, 55, 75].map((h, i) => (
            <span
              key={i}
              style={{ height: `${h}%` }}
              className={`flex-1 rounded-[0.5px] ${
                h > 80 ? 'bg-[#67E8F9]/80' : 'bg-[#F4D57D]/80'
              }`}
            />
          ))}
        </div>
      </div>
      <div className="pt-1.5 border-t border-white/10">
        <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
          <div className="h-full w-2/3 bg-[#F4D57D]/85" />
        </div>
      </div>
    </div>
  );
}

export const KioskSettingsTab: React.FC<KioskSettingsTabProps> = ({
  config,
  adminToken,
  onConfigUpdated,
  onNotify,
}) => {
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);

  const kioskUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/kiosk';
    return `${window.location.origin}/kiosk`;
  }, []);

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(kioskUrl);
      setCopied(true);
      onNotify('Kiosk URL copied to clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify('Could not copy automatically — select the URL to copy it.');
    }
  };

  const applyPatch = async (patch: Partial<KioskConfig>, toastLabel: string) => {
    if (!adminToken) return;
    setSaving(true);
    try {
      const res = await borixApi.updateKioskConfig(patch, adminToken);
      onConfigUpdated(res.kioskConfig);
      onNotify(toastLabel);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update kiosk settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Kiosk URL Share Card */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] flex items-center justify-center text-amber-700 dark:text-amber-400 shrink-0">
            <Monitor className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
              Kiosk Display URL
            </h2>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5 leading-relaxed">
              Open this read-only URL on wall-mounted iPads, TVs, or status screens. Login buttons, navigation, and footers are completely hidden, and changes below sync live.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <input
            type="text"
            readOnly
            value={kioskUrl}
            aria-label="Kiosk mode URL"
            onFocus={(e) => e.currentTarget.select()}
            className="flex-1 h-11 px-3.5 rounded-lg border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono text-xs sm:text-sm text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
          />
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyUrl()}
              className="h-11 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Copied' : 'Copy URL'}</span>
            </button>
            <a
              href="/kiosk"
              target="_blank"
              rel="noopener noreferrer"
              className="h-11 px-4 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F7F4EE] dark:bg-[#141210] hover:border-amber-600/60 dark:hover:border-amber-400/60 text-[#1C1917] dark:text-[#F5F1EA] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <span>Open</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </section>

      {/* Display Style Selector */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-amber-700 dark:text-amber-400" />
          <h2 className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]">
            Display Style
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {STYLE_OPTIONS.map((option) => {
            const selected = config.style === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={saving}
                aria-pressed={selected}
                onClick={() => {
                  if (selected) return;
                  void applyPatch({ style: option.id }, `Kiosk style set to ${option.label}.`);
                }}
                className={`text-left rounded-xl border p-4 space-y-3 transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/70 ${
                  selected
                    ? 'border-amber-600 dark:border-amber-400 bg-amber-50/60 dark:bg-amber-950/20'
                    : 'border-[#DFD8CA] dark:border-[#2E2924] bg-[#FAF8F4] dark:bg-[#171412] hover:border-amber-600/50 dark:hover:border-amber-400/50'
                }`}
              >
                <StyleWireframe style={option.id} />
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                      {option.label}
                    </p>
                    <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5 leading-relaxed">
                      {option.description}
                    </p>
                  </div>
                  <span
                    className={`mt-0.5 w-4 h-4 rounded-full border shrink-0 flex items-center justify-center ${
                      selected
                        ? 'border-amber-600 bg-amber-600 dark:border-amber-400 dark:bg-amber-400'
                        : 'border-[#C8BFAF] dark:border-[#4B433B]'
                    }`}
                    aria-hidden="true"
                  >
                    {selected && <span className="w-1.5 h-1.5 rounded-full bg-white dark:bg-[#141210]" />}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Element Visibility Toggles */}
      <section className="rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-5 sm:p-6 divide-y divide-[#EAE4D8] dark:divide-[#2A2520]">
        <div className="pb-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
              Show Top Bar
            </p>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
              Display a minimal BORIX header strip with the active station and status. Turn off for a frameless edge-to-edge screen.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.showTopBar}
            disabled={saving}
            onClick={() =>
              void applyPatch(
                { showTopBar: !config.showTopBar },
                !config.showTopBar ? 'Kiosk top bar enabled.' : 'Kiosk top bar hidden.'
              )
            }
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-60 ${
              config.showTopBar ? 'bg-amber-600 dark:bg-amber-500' : 'bg-[#D5CEC1] dark:bg-[#3A332B]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                config.showTopBar ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="py-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
              Show EQ Spectrum Analyzer
            </p>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
              Include the 7-band VFD equalizer in kiosk displays. Automatically honors your live FFT spectrum setting.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.showEq}
            disabled={saving}
            onClick={() =>
              void applyPatch(
                { showEq: !config.showEq },
                !config.showEq ? 'Kiosk EQ shown.' : 'Kiosk EQ hidden.'
              )
            }
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-60 ${
              config.showEq ? 'bg-amber-600 dark:bg-amber-500' : 'bg-[#D5CEC1] dark:bg-[#3A332B]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                config.showEq ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="py-4 flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-start gap-2.5">
            <Globe className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                Show Station Website URL
              </p>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Displays the active radio station&apos;s website as plain text (non-clickable) so unattended displays won&apos;t navigate away.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.showStationUrl}
            disabled={saving}
            onClick={() =>
              void applyPatch(
                { showStationUrl: !config.showStationUrl },
                !config.showStationUrl
                  ? 'Station website URL shown on kiosk.'
                  : 'Station website URL hidden on kiosk.'
              )
            }
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-60 ${
              config.showStationUrl ? 'bg-amber-600 dark:bg-amber-500' : 'bg-[#D5CEC1] dark:bg-[#3A332B]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                config.showStationUrl ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="pt-4 flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-start gap-2.5">
            <ListMusic className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-[#1C1917] dark:text-[#F5F1EA]">
                Show Next Track
              </p>
              <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
                Displays a compact Up Next strip with thumbnail, song title, and artist below the progress bar whenever upcoming tracks are available.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.showNextTrack}
            disabled={saving}
            onClick={() =>
              void applyPatch(
                { showNextTrack: !config.showNextTrack },
                !config.showNextTrack
                  ? 'Next track shown on kiosk.'
                  : 'Next track hidden on kiosk.'
              )
            }
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-60 ${
              config.showNextTrack ? 'bg-amber-600 dark:bg-amber-500' : 'bg-[#D5CEC1] dark:bg-[#3A332B]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                config.showNextTrack ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </section>
    </div>
  );
};
