import { useEffect, useRef, useState } from 'react';

/** How many recipes a section lists at first, and how many "Show more" adds. */
const SHOWN_FIRST = 12;
const SHOWN_MORE = 24;

/**
 * One section of "Manage demo": whether it is open, and how much of its list is shown. A search opens the
 * sections with matches and closes the others; once it is cleared each is as the owner left it.
 */
export function useManageSection(search: string, found: number, startsOpen: boolean) {
  const [isOpen, setIsOpen] = useState(startsOpen);
  /** Opened or closed by hand during this search. */
  const [openInSearch, setOpenInSearch] = useState<boolean | null>(null);
  const [limit, setLimit] = useState(SHOWN_FIRST);
  const [lastSearch, setLastSearch] = useState(search);
  if (lastSearch !== search) {
    setLastSearch(search);
    setOpenInSearch(null);
    setLimit(SHOWN_FIRST);
  }
  const open = search === '' ? isOpen : (openInSearch ?? found > 0);

  // "Show more" can be gone after the press, so the focus goes to the first row it has added.
  const listRef = useRef<HTMLUListElement>(null);
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    const at = firstNew.current;
    firstNew.current = null;
    const row = at === null ? undefined : listRef.current?.children[at];
    if (row instanceof HTMLElement) (row.querySelector<HTMLElement>('button:not(:disabled)') ?? row).focus();
  }, [limit]);

  return {
    open,
    toggle: () => (search === '' ? setIsOpen(!open) : setOpenInSearch(!open)),
    limit,
    listRef,
    /** How many "Show more" would add now. */
    more: Math.min(SHOWN_MORE, Math.max(0, found - limit)),
    showMore: () => {
      firstNew.current = limit;
      setLimit(limit + SHOWN_MORE);
    },
  };
}

export type ManageSectionState = ReturnType<typeof useManageSection>;
