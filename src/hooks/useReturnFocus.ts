import { useCallback, useEffect, useRef } from 'react';
import { isFocusLost } from '../utils/focus';

/**
 * For a button that is disabled while its action runs, which drops the focus. Call the returned
 * function when the action starts; once `busy` ends, the focus goes back to where it was then,
 * unless the user has moved it meanwhile.
 */
export function useReturnFocus(busy: boolean): () => void {
  const from = useRef<Element | null>(null);
  useEffect(() => {
    if (busy) return;
    if (from.current instanceof HTMLElement && isFocusLost()) from.current.focus({ preventScroll: true });
    from.current = null;
  }, [busy]);
  return useCallback(() => {
    from.current = document.activeElement;
  }, []);
}
