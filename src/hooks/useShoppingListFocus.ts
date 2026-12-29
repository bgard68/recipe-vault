import { useLayoutEffect, useRef } from 'react';
import type { ShownRow } from '../utils/openEdits';
import type { MoveControl } from './useMoveIngredient';

type WantedFocus = { after: 'removal'; key: string } | { after: 'move'; key: string; control: MoveControl };

/**
 * Where focus goes after a change to the shopping list. A line that goes takes the focused control
 * off the page: focus then goes to the line that took its place, or to the page's heading, so a
 * keyboard user is not sent back to the top. A moved line keeps focus on the arrow that was pressed,
 * and a dragged one on its grip.
 */
export function useShoppingListFocus() {
  const rootRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const wanted = useRef<WantedFocus | null>(null);

  useLayoutEffect(() => {
    const next = wanted.current;
    if (next === null) return;
    wanted.current = null;
    const lines = rootRef.current?.querySelectorAll<HTMLElement>('li[data-row-key]') ?? [];
    const line = [...lines].find((li) => li.dataset.rowKey === next.key);
    if (next.after === 'move') {
      // The first line has no way up and the last none down, so the line's other arrow takes over.
      const button =
        next.control === 'grip'
          ? line?.querySelector<HTMLButtonElement>('button[data-grip]')
          : (line?.querySelector<HTMLButtonElement>(`button[data-move="${next.control}"]:not(:disabled)`) ??
            line?.querySelector<HTMLButtonElement>('button[data-move]:not(:disabled)'));
      button?.focus();
      return;
    }
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (line?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? headingRef.current)?.focus();
    // On every render: a change that leaves the list as it was must not move focus later.
  });

  /** Call before a change that may take `row` off the list; without them, the heading is next. */
  const leaving = (rows: ShownRow[] = [], row?: ShownRow) => {
    const at = row ? rows.indexOf(row) : -1;
    wanted.current = { after: 'removal', key: (rows[at + 1] ?? rows[at - 1])?.key ?? '' };
  };

  /** Call before a change that moves `row`, with what it is moved by. */
  const moving = (row: ShownRow, control: MoveControl) => {
    wanted.current = { after: 'move', key: row.key, control };
  };

  return { rootRef, headingRef, leaving, moving };
}
