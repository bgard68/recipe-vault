import { useLayoutEffect, useRef, useState } from 'react';

/** Marks a row's remove button, so that focus can move to it when a row beside it is removed. */
export const REMOVE_BUTTON = { 'data-remove-row': '' };

/**
 * Keeps the keyboard focus in a list whose rows can be removed. The pressed button goes with its
 * row, which would leave the focus on the page body: it moves to the next row's remove button, else
 * the previous row's, else (the last row was removed) the list's Add button.
 */
export function useRemoveRowFocus() {
  const listRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const [removed, setRemoved] = useState<{ index: number; wasOnlyRow: boolean } | null>(null);

  // After the render without the row, where the next row has taken the removed one's place.
  useLayoutEffect(() => {
    if (!removed) return;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-remove-row]') ?? [];
    const button = removed.wasOnlyRow ? undefined : buttons[Math.min(removed.index, buttons.length - 1)];
    (button ?? addRef.current)?.focus();
  }, [removed]);

  /** Call it together with the state change that removes the row at `index` of `count` rows. */
  const rowRemoved = (index: number, count: number) => setRemoved({ index, wasOnlyRow: count === 1 });

  return { listRef, addRef, rowRemoved };
}
