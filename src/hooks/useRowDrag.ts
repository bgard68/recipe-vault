import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { clearRowDrag, scrollNearEdge, showRowDrag } from '../utils/rowDragLayout';

/** How far a pressed grip moves before it is a drag, in px: a finger never taps quite still. */
const DRAG_START = 6;
/** The bit of `buttons` for the main mouse button, a finger or a pen's tip. */
const MAIN_BUTTON = 1;

/** A grip that is held down, dragged or not. */
interface Press {
  rowKey: string;
  pointerId: number;
  x: number;
  y: number;
}

interface UseRowDragOptions {
  /** The list of rows. A row's element carries its key as `data-row-key`. */
  listRef: RefObject<HTMLElement | null>;
  /** The row was let go at this position, which can be the one it had. */
  onDrop: (rowKey: string, to: number) => void;
  /** The grip was pressed without dragging: a tap, a click, or the keyboard. */
  onTap: (rowKey: string) => void;
}

/**
 * Drags the rows of a list by their grips, with a mouse, a finger or a pen. The order changes only
 * on the drop. Escape, a cancelled or lost pointer, a button that turns out to be let go already,
 * and the row or the list going away all end the drag with the rows where they were.
 */
export function useRowDrag({ listRef, onDrop, onTap }: UseRowDragOptions) {
  const [press, setPress] = useState<Press | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const wasDragged = useRef(false);
  const drop = useEffectEvent(onDrop);

  // Everything a press needs is set up here, so that whatever ends it also removes it all, before
  // the page is painted again.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!press || !list) return undefined;
    const scroller = list.closest<HTMLElement>('.form-scroll');
    const listeners = new AbortController();
    const { signal } = listeners;
    let pointerY = press.y;
    // Where the row is held, from the top of the list; null until the press becomes a drag.
    let heldAt: number | null = null;
    let frame = 0;
    let frameTime: number | null = null;

    const end = () => {
      setPress(null);
      setIsDragging(false);
    };

    const show = (held: number) =>
      showRowDrag(list, press.rowKey, held, pointerY - list.getBoundingClientRect().top);

    // Each frame, not each pointer event: a pointer held still at the edge goes on scrolling, and
    // the mouse wheel moves the list under it.
    const onFrame = (time: number) => {
      if (heldAt === null) return;
      if (scroller) scrollNearEdge(scroller, list, pointerY, time - (frameTime ?? time));
      frameTime = time;
      if (show(heldAt) === null) end();
      else frame = requestAnimationFrame(onFrame);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== press.pointerId) return;
      // Let go where the page was not told, for example behind the browser's own menu.
      if ((e.buttons & MAIN_BUTTON) === 0) {
        end();
        return;
      }
      pointerY = e.clientY;
      if (heldAt !== null || Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_START) return;
      heldAt = press.y - list.getBoundingClientRect().top;
      wasDragged.current = true;
      setIsDragging(true);
      frame = requestAnimationFrame(onFrame);
    };

    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== press.pointerId) return;
      pointerY = e.clientY;
      const to = heldAt === null ? null : show(heldAt);
      end();
      if (to !== null) drop(press.rowKey, to);
    };

    const onLost = (e: PointerEvent) => {
      if (e.pointerId === press.pointerId) end();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || heldAt === null) return;
      // The dialog around the list closes on Escape: this one is only for the drag.
      e.stopPropagation();
      end();
    };

    // On the window: when a captured grip is removed from the page, only the document hears of it.
    window.addEventListener('pointermove', onMove, { signal });
    window.addEventListener('pointerup', onUp, { signal });
    window.addEventListener('pointercancel', onLost, { signal });
    window.addEventListener('lostpointercapture', onLost, { signal });
    window.addEventListener('keydown', onKeyDown, { signal, capture: true });
    return () => {
      listeners.abort();
      cancelAnimationFrame(frame);
      clearRowDrag(list);
    };
  }, [press, listRef]);

  /** The handlers of a row's grip button. */
  const gripProps = (rowKey: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (press || e.button !== 0 || !e.isPrimary) return;
      wasDragged.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      setPress({ rowKey, pointerId: e.pointerId, x: e.clientX, y: e.clientY });
    },
    onClick: (e: MouseEvent) => {
      // Letting go of a dragged grip can end in a click, which is no tap. The keyboard's has no
      // detail, and is never one of those.
      if (wasDragged.current && e.detail > 0) return;
      onTap(rowKey);
    },
  });

  return { draggedKey: isDragging ? (press?.rowKey ?? null) : null, gripProps };
}
