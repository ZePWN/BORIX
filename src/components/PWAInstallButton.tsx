import React, { useState } from 'react';
import { Download, Share, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-600/40 dark:border-amber-400/40 bg-amber-600/10 dark:bg-amber-400/10 text-amber-800 dark:text-amber-300 hover:bg-amber-600/20 dark:hover:bg-amber-400/20 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
      >
        <Download className="w-3.5 h-3.5" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] text-xs font-medium text-[#1C1917] dark:text-[#F5F1EA] hover:border-amber-600/60 dark:hover:border-amber-400/60 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
        >
          <Share className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
          <span>Install on iOS</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-heading"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          >
            <div className="w-full max-w-sm rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-4 shadow-xl">
              <div className="flex items-center justify-between gap-2">
                <h3
                  id="ios-install-heading"
                  className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]"
                >
                  Install <span className="font-extrabold tracking-[0.12em] uppercase">BORIX</span> on iOS
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close iOS install instructions"
                  className="p-1.5 rounded-lg text-[#6B6257] hover:text-[#1C1917] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="text-sm text-[#5E564C] dark:text-[#B5ACA0] space-y-2 leading-relaxed list-decimal list-inside">
                <li>
                  Tap the <strong className="text-[#1C1917] dark:text-[#F5F1EA]">Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-[#1C1917] dark:text-[#F5F1EA]">Add to Home Screen</strong>.
                </li>
                <li>
                  Open <strong className="font-extrabold tracking-[0.1em] uppercase text-[#1C1917] dark:text-[#F5F1EA]">BORIX</strong> from your home screen for full-screen standalone mode and lock screen controls.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full h-10 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold cursor-pointer"
              >
                Got It
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-5 z-40 flex items-center gap-2 rounded-lg border border-amber-600/40 bg-[#1C1916] px-3.5 py-2 text-xs font-medium text-amber-300 shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline — Reconnecting to BORIX when network returns</span>
    </div>
  );
};
