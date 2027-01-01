import { useEffect, useRef, useState, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

// The panels of the open dialogs, oldest first. Only the newest one traps Tab: a dialog opened
// on top of another (the save-conflict dialog over the recipe form) would otherwise have both
// traps pulling focus, each into its own panel. Only the newest one hears Escape, too
// (useDialogEscape).
const openPanels: HTMLElement[] = [];

/** Whether this is the panel of the dialog opened last, of those still open. */
export function isTopDialog(panel: HTMLElement | null): boolean {
  return panel !== null && openPanels[openPanels.length - 1] === panel;
}

/**
 * Put this attribute on the control that should take focus when the dialog opens. Unlike
 * autoFocus, which React applies during commit, it is applied by this hook's effect, after a
 * dialog closing in the same update has returned focus to its own opener.
 */
export const INITIAL_FOCUS_ATTRIBUTE = 'data-dialog-initial-focus';

/** The focused element when it is a real control outside the panel; otherwise null. */
function focusedOutside(active: Element | null, panel: HTMLElement): HTMLElement | null {
  if (!(active instanceof HTMLElement) || active === document.body || panel.contains(active)) return null;
  return active;
}

function visibleFocusables(panel: HTMLElement): HTMLElement[] {
  // :disabled as well: a control in a disabled fieldset has no `disabled` attribute of its own.
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0 && !el.matches(':disabled')
  );
}

/**
 * Focus management for a modal dialog (role="dialog" aria-modal="true").
 *
 * aria-modal tells assistive tech the page behind is inert, but the browser does not enforce
 * it: without this, Tab walks out of the dialog into controls the user cannot see, and on
 * close focus drops to <body>, losing the user's place. This hook:
 * - moves focus into the panel on open (leaving an autoFocus child alone),
 * - keeps Tab / Shift+Tab cycling inside the panel (only the most recently opened dialog's
 *   panel, when one dialog opens over another),
 * - returns focus to the element that opened the dialog when it closes (or, when that element
 *   was a closing dialog's, to where that dialog returned focus).
 *
 * The panel element should have tabIndex={-1} so it can take focus when it has no controls.
 */
export function useDialogFocus(panelRef: RefObject<HTMLElement | null>): void {
  // Captured during the first render, before React commits: an autoFocus child is focused
  // during commit, before any effect runs, so reading activeElement in the effect would
  // record that child instead of the opener.
  // The body is what has focus when nothing has, so it is no opener: this hook's cleanup can run
  // after the user has gone on to another control, and giving focus to the body could take it from there.
  const [opener] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
  );
  // The element focused inside the panel on first open. Refs survive StrictMode's dev-only
  // unmount/remount of effects, so the remount can put focus back here (e.g. the autoFocus
  // title input) instead of on the bare panel.
  const initialFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;

    const active = document.activeElement;
    // Where focus goes back on close. When one dialog hands over to another (the Security
    // dialog's "Delete My Data" button closes it and opens the delete dialog), the opener was
    // removed in the same update. React runs the closing dialog's cleanup, which returned focus
    // to its own opener, before this effect, so that element (still on the page) is used.
    const returnTo = opener?.isConnected ? opener : focusedOutside(active, panel);
    if (active instanceof HTMLElement && panel.contains(active)) {
      initialFocus.current ??= active;
    } else if (initialFocus.current?.isConnected && panel.contains(initialFocus.current)) {
      initialFocus.current.focus();
    } else {
      const preferred = panel.querySelector<HTMLElement>(`[${INITIAL_FOCUS_ATTRIBUTE}]`);
      if (preferred) {
        preferred.focus();
        initialFocus.current = preferred;
      } else {
        panel.focus();
      }
    }

    openPanels.push(panel);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !isTopDialog(panel)) return;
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
      const index = openPanels.lastIndexOf(panel);
      if (index !== -1) openPanels.splice(index, 1);
      if (returnTo?.isConnected) returnTo.focus();
    };
  }, [panelRef, opener]);
}
