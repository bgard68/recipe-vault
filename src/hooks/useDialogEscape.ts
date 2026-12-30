import { useEffect, useRef, type RefObject } from 'react';
import { isTopDialog } from './useDialogFocus';

/**
 * Calls `onEscape` for an Escape while this dialog is the one opened last. The dialog decides there
 * whether it closes: when it stays open (it is busy, say), the dialogs below do not hear the key
 * either. The panel must be the one given to useDialogFocus, which knows the order of the dialogs.
 *
 * Controls inside the dialog hear the key first, so a menu or a box can keep an Escape for itself
 * with stopPropagation.
 */
export function useDialogEscape(panelRef: RefObject<HTMLElement | null>, onEscape: () => void): void {
  const latest = useRef(onEscape);
  useEffect(() => {
    latest.current = onEscape;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopDialog(panelRef.current)) return;
      // React may take this dialog off the page before the next listener runs, and the dialog below
      // would then be the top one for the same key press. Immediate, so that this holds in whatever
      // order the dialogs began to listen.
      e.stopImmediatePropagation();
      latest.current();
    };
    document.addEventListener('keydown', onKeyDown);
    // An event sent to the window itself never passes the document. No other reaches this one.
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [panelRef]);
}
