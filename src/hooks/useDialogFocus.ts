import { useEffect, useRef, useState, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function visibleFocusables(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0
  );
}

/**
 * Focus management for a modal dialog (role="dialog" aria-modal="true").
 *
 * aria-modal tells assistive tech the page behind is inert, but the browser does not enforce
 * it: without this, Tab walks out of the dialog into controls the user cannot see, and on
 * close focus drops to <body>, losing the user's place. This hook:
 * - moves focus into the panel on open (leaving an autoFocus child alone),
 * - keeps Tab / Shift+Tab cycling inside the panel,
 * - returns focus to the element that opened the dialog when it closes.
 *
 * The panel element should have tabIndex={-1} so it can take focus when it has no controls.
 */
export function useDialogFocus(panelRef: RefObject<HTMLElement | null>): void {
  // Captured during the first render, before React commits: an autoFocus child is focused
  // during commit, before any effect runs, so reading activeElement in the effect would
  // record that child instead of the opener.
  const [opener] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  );
  // The element focused inside the panel on first open. Refs survive StrictMode's dev-only
  // unmount/remount of effects, so the remount can put focus back here (e.g. the autoFocus
  // title input) instead of on the bare panel.
  const initialFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;

    const active = document.activeElement;
    if (active instanceof HTMLElement && panel.contains(active)) {
      initialFocus.current ??= active;
    } else if (initialFocus.current?.isConnected && panel.contains(initialFocus.current)) {
      initialFocus.current.focus();
    } else {
      panel.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const focusables = visibleFocusables(panel);
      if (focusables.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement;
      const inside = current instanceof Node && panel.contains(current);

      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (current === first || current === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener?.isConnected) opener.focus();
    };
  }, [panelRef, opener]);
}
