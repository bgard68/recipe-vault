import { useEffect, useRef, useState } from 'react';

/** How many recipes a list shows at first, and how many each press adds. */
const STEP = 24;

/** Shows a long list a part at a time, from the start again for each search. */
export function useShowMore<T>(all: readonly T[], search: string) {
  const [limit, setLimit] = useState(STEP);
  const [lastSearch, setLastSearch] = useState(search);
  if (lastSearch !== search) {
    setLastSearch(search);
    setLimit(STEP);
  }

  // The button can be gone after the press, so the focus goes to the first row it has added.
  const listRef = useRef<HTMLUListElement>(null);
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    const at = firstNew.current;
    firstNew.current = null;
    const row = at === null ? undefined : listRef.current?.children[at];
    if (row instanceof HTMLElement) (row.querySelector<HTMLElement>('input:not(:disabled)') ?? row).focus();
  }, [limit]);

  return {
    shown: all.slice(0, limit),
    listRef,
    /** How many a press would add now. */
    more: Math.min(STEP, Math.max(0, all.length - limit)),
    showMore: () => {
      firstNew.current = limit;
      setLimit(limit + STEP);
    },
  };
}
