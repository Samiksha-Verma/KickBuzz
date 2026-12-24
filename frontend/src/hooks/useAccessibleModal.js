import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Accessible modal/dialog hook:
 *  - Moves focus inside the dialog when opened.
 *  - Traps Tab / Shift+Tab focus within the dialog while open.
 *  - Closes on Escape when allowed.
 *  - Restores focus to the triggering element when closed.
 */
export function useAccessibleModal(isOpen, onClose, { disableEscape = false } = {}) {
  const containerRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const el = containerRef.current;
    if (el) {
      const focusables = el.querySelectorAll(FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        el.focus();
      }
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !disableEscape) {
        event.preventDefault();
        onClose?.();
        return;
      }

      if (event.key === 'Tab' && el) {
        const focusables = Array.from(el.querySelectorAll(FOCUSABLE_SELECTOR));
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose, disableEscape]);

  return containerRef;
}
