import { useCallback, useLayoutEffect, useRef } from 'react';
import { isFocusLost } from '../utils/focus';

/** How to find where the focus belongs after an action. */
export type FindTarget = () => HTMLElement | null | undefined;

/**
 * For an action that can take away the control that started it, as removing a card does. Call the
 * returned function when the action starts. Its answer is asked for once `waiting` ends, and only if the
 * user has not moved the focus meanwhile.
 */
export function useFocusAfter(waiting: boolean): (find: FindTarget) => void {
  const target = useRef<FindTarget | null>(null);
  // Before the user can press again. A later effect could run only after the next press, and would then take
  // its target for that of the action that has just ended.
  useLayoutEffect(() => {
    if (waiting) return;
    const find = target.current;
    target.current = null;
    if (find && isFocusLost()) find()?.focus();
  }, [waiting]);
  return useCallback((find: FindTarget) => {
    target.current = find;
  }, []);
}
