import React, { useEffect, useState } from 'react';
import { Delete, X } from 'lucide-react';

const MAX_PIN_LENGTH = 8;
const KEYPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

interface PinSignInModalProps {
  open: boolean;
  isReadOnlyViewer: boolean;
  pin: string;
  busy: boolean;
  error: string | null;
  onPinChange: (nextPin: string) => void;
  onSubmit: (e?: React.FormEvent) => void;
  onClose: () => void;
}

export const PinSignInModal: React.FC<PinSignInModalProps> = ({
  open,
  isReadOnlyViewer,
  pin,
  busy,
  error,
  onPinChange,
  onSubmit,
  onClose,
}) => {
  const [isLargeDisplay, setIsLargeDisplay] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const handleChange = (e: MediaQueryListEvent) => setIsLargeDisplay(e.matches);
    setIsLargeDisplay(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  // Support physical keyboards (desktop / iPad Magic Keyboard) and Escape while the keypad modal is open
  // without forcing iPadOS to pop up the software keyboard over the on-screen keypad.
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (!isLargeDisplay) return;

      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (isEditingInput) return;

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        if (!busy && pin.length < MAX_PIN_LENGTH) {
          onPinChange(pin + e.key);
        }
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (!busy && pin.length > 0) {
          onPinChange(pin.slice(0, -1));
        }
      } else if (e.key === 'Delete') {
        e.preventDefault();
        if (!busy && pin.length > 0) {
          onPinChange('');
        }
      } else if (e.key === 'Enter') {
        if (!busy && pin.length > 0) {
          e.preventDefault();
          onSubmit();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isLargeDisplay, busy, pin, onPinChange, onSubmit, onClose]);

  if (!open) return null;

  const appendDigit = (digit: string) => {
    if (busy || pin.length >= MAX_PIN_LENGTH) return;
    onPinChange(pin + digit);
  };

  const handleBackspace = () => {
    if (busy || pin.length === 0) return;
    onPinChange(pin.slice(0, -1));
  };

  const handleClear = () => {
    if (busy || pin.length === 0) return;
    onPinChange('');
  };

  const keyBaseClass =
    'h-14 rounded-xl border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] hover:bg-[#EFEAE0] dark:hover:bg-[#231F1B] hover:border-amber-600/50 dark:hover:border-amber-400/50 active:scale-[0.97] active:bg-amber-100/70 dark:active:bg-amber-500/15 text-[#1C1917] dark:text-[#F5F1EA] font-mono tabular-nums text-2xl font-semibold flex items-center justify-center transition-all touch-manipulation select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/70';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="switch-pin-heading"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-sm rounded-2xl border border-[#DFD8CA] dark:border-[#2E2924] bg-white dark:bg-[#1C1916] p-6 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2
              id="switch-pin-heading"
              className="font-display text-lg font-bold text-[#1C1917] dark:text-[#F5F1EA]"
            >
              {isReadOnlyViewer ? (
                <>
                  Sign In to{' '}
                  <span className="font-extrabold tracking-[0.1em] uppercase">BORIX</span>
                </>
              ) : (
                'Enter PIN'
              )}
            </h2>
            <p className="text-xs text-[#6B6257] dark:text-[#A1978A] mt-0.5">
              Listener PIN (4–8 digits)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PIN dialog"
            className="p-2 rounded-lg text-[#6B6257] hover:text-[#1C1917] hover:bg-[#F3EFE7] dark:text-[#A1978A] dark:hover:text-[#F5F1EA] dark:hover:bg-[#2A2520] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          {/* Compact native keyboard input on phones (< md) */}
          <div className="md:hidden">
            <label htmlFor="borix-switch-pin" className="sr-only">
              Listener PIN (4–8 digits)
            </label>
            <input
              id="borix-switch-pin"
              type="password"
              inputMode="numeric"
              autoFocus={!isLargeDisplay}
              maxLength={MAX_PIN_LENGTH}
              value={pin}
              onChange={(e) => onPinChange(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="••••"
              className="w-full h-12 px-4 rounded-xl border border-[#DFD8CA] dark:border-[#322C26] bg-[#F7F4EE] dark:bg-[#141210] font-mono tabular-nums text-xl tracking-[0.35em] text-[#1C1917] dark:text-[#F5F1EA] focus:outline-none focus:border-amber-600 dark:focus:border-amber-400"
            />
          </div>

          {/* Recessed black-glass VFD readout & tactile keypad on iPads / larger displays (md+) */}
          <div className="hidden md:block space-y-4">
            <div
              role="status"
              aria-live="polite"
              aria-label={pin.length === 0 ? 'No digits entered' : `${pin.length} digits entered`}
              className="h-14 rounded-xl border border-[#2D2722] bg-[#0B0A09] shadow-[inset_0_2px_12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.04)] px-4 flex items-center justify-center gap-3 select-none"
            >
              {Array.from({ length: MAX_PIN_LENGTH }).map((_, index) => {
                const filled = index < pin.length;
                return (
                  <span
                    key={index}
                    aria-hidden="true"
                    className={`rounded-full transition-all duration-100 ${
                      filled
                        ? 'w-3 h-3 bg-[#F4D57D] shadow-[0_0_8px_rgba(244,213,125,0.75)] scale-100'
                        : index < 4
                          ? 'w-2.5 h-2.5 bg-white/15 scale-100'
                          : 'w-2 h-2 bg-white/[0.08] scale-95'
                    }`}
                  />
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2.5" role="group" aria-label="PIN keypad">
              {KEYPAD_DIGITS.map((digit) => (
                <button
                  key={digit}
                  type="button"
                  disabled={busy || pin.length >= MAX_PIN_LENGTH}
                  onClick={() => appendDigit(digit)}
                  aria-label={`Digit ${digit}`}
                  className={keyBaseClass}
                >
                  {digit}
                </button>
              ))}

              <button
                type="button"
                disabled={busy || pin.length === 0}
                onClick={handleClear}
                aria-label="Clear PIN"
                className="h-14 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F3EFE7] dark:bg-[#171412] hover:bg-[#EAE4D8] dark:hover:bg-[#231F1B] active:scale-[0.97] text-[#5E564C] dark:text-[#B5ACA0] text-xs font-mono uppercase tracking-[0.14em] font-semibold flex items-center justify-center transition-all touch-manipulation select-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/70"
              >
                Clear
              </button>

              <button
                type="button"
                disabled={busy || pin.length >= MAX_PIN_LENGTH}
                onClick={() => appendDigit('0')}
                aria-label="Digit 0"
                className={keyBaseClass}
              >
                0
              </button>

              <button
                type="button"
                disabled={busy || pin.length === 0}
                onClick={handleBackspace}
                aria-label="Delete last digit"
                className="h-14 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] bg-[#F3EFE7] dark:bg-[#171412] hover:bg-[#EAE4D8] dark:hover:bg-[#231F1B] active:scale-[0.97] text-[#5E564C] dark:text-[#B5ACA0] flex items-center justify-center transition-all touch-manipulation select-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/70"
              >
                <Delete className="w-5 h-5" />
              </button>
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="text-xs font-medium text-red-700 dark:text-red-400 text-center md:text-left"
            >
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 md:grid md:grid-cols-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-10 md:h-11 px-4 rounded-xl border border-[#DFD8CA] dark:border-[#2E2924] text-xs font-medium text-[#5E564C] dark:text-[#B5ACA0] hover:bg-[#F7F4EE] dark:hover:bg-[#231F1B] transition-colors cursor-pointer touch-manipulation"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || (isLargeDisplay && pin.length === 0)}
              className="h-10 md:h-11 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-[#141210] text-xs font-semibold disabled:opacity-50 transition-colors cursor-pointer touch-manipulation"
            >
              {busy ? 'Verifying...' : 'Sign In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
