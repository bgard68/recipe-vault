/*
 * What dragging a row looks like: the row goes with the pointer, and the rows it passes make room
 * where it would land. The page keeps its order until the drop, so everything here is measured with
 * offsetTop, which leaves these transforms out. It counts from the list, which must be positioned.
 */

/** How close to the edge of the scrolling part the pointer starts to scroll it, in px. */
const EDGE = 48;
/** The scrolling speed at the edge, in px per ms. */
const MAX_SPEED = 0.9;
/** A frame that came late (a busy page) counts for no more than this, in ms. */
const LONGEST_FRAME = 50;

const limit = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

const rowsIn = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('[data-row-key]')];

const bottomOf = (row: HTMLElement) => row.offsetTop + row.offsetHeight;

const moveBy = (row: HTMLElement, px: number) => {
  row.style.transform = px === 0 ? '' : `translateY(${px}px)`;
};

/**
 * Shows the row held at `heldAt` with the pointer now at `y` (both px from the top of the list), and
 * returns the position it would land on. Null when the row is gone or is the only one left.
 */
export function showRowDrag(list: HTMLElement, rowKey: string, heldAt: number, y: number): number | null {
  const rows = rowsIn(list);
  const from = rows.findIndex((row) => row.dataset.rowKey === rowKey);
  if (from === -1 || rows.length === 1) return null;
  const dragged = rows[from];

  // Rows differ in height, so a row is passed at its middle.
  const to = rows.filter((row) => row !== dragged && row.offsetTop + row.offsetHeight / 2 < y).length;
  // The dragged row's height and the space between two rows.
  const room =
    from < rows.length - 1
      ? rows[from + 1].offsetTop - dragged.offsetTop
      : bottomOf(dragged) - bottomOf(rows[from - 1]);

  rows.forEach((row, index) => {
    if (index > from && index <= to) moveBy(row, -room);
    else if (index < from && index >= to) moveBy(row, room);
    else moveBy(row, 0);
  });
  // Kept inside the list: below it, the row would make the form longer and scroll on without end.
  moveBy(dragged, limit(y - heldAt, -dragged.offsetTop, list.offsetHeight - bottomOf(dragged)));
  return to;
}

/** Puts every row back in its own place on the page. */
export function clearRowDrag(list: HTMLElement): void {
  for (const row of rowsIn(list)) moveBy(row, 0);
}

/** What scrolls the list, and the part of the screen it is seen in. */
interface Scroller {
  scrollTop: number;
  getBoundingClientRect: () => Pick<DOMRect, 'top' | 'bottom' | 'height'>;
}

/** The page, seen from under its header, where that stays in view (.top-nav), to the window's bottom. */
const PAGE: Scroller = {
  get scrollTop() {
    return document.documentElement.scrollTop;
  },
  set scrollTop(px) {
    document.documentElement.scrollTop = px;
  },
  getBoundingClientRect: () => {
    // Measured each time: a header that scrolls away, as on a phone, soon covers nothing.
    const header = document.querySelector('.top-nav')?.getBoundingClientRect().bottom ?? 0;
    const top = Math.max(0, header);
    return { top, bottom: window.innerHeight, height: window.innerHeight - top };
  },
};

/** What to scroll while a row of this list is dragged: the form around the list, or else the page. */
export function scrollerOf(list: HTMLElement): Scroller {
  return list.closest<HTMLElement>('.form-scroll') ?? PAGE;
}

/**
 * Scrolls while the pointer is near the top or bottom edge, or past it: faster closer to the edge,
 * and only until the end of the list is in view.
 */
export function scrollNearEdge(scroller: Scroller, list: HTMLElement, pointerY: number, elapsed: number): void {
  const view = scroller.getBoundingClientRect();
  const rows = list.getBoundingClientRect();
  // A phone on its side leaves little height: the two edges must not meet.
  const edge = Math.min(EDGE, view.height / 4);
  const above = view.top + edge - pointerY;
  const below = pointerY - (view.bottom - edge);
  const distance = (near: number) =>
    Math.ceil(limit(near / edge, 0, 1) * MAX_SPEED * Math.min(elapsed, LONGEST_FRAME));

  if (above > 0 && rows.top < view.top) scroller.scrollTop -= distance(above);
  else if (below > 0 && rows.bottom > view.bottom) scroller.scrollTop += distance(below);
}
