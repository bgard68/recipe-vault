import { useEffect, useRef, useState, type FocusEvent } from 'react';

/** Whether the panel under the search box is open, and where focus goes when a button there is pressed. */
export function useSearchPanel() {
  const [open, setOpen] = useState(false);
  /** The box and its panel: a press or focus elsewhere closes the panel. */
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  return {
    open,
    rootRef,
    boxRef,
    fieldRef,
    panelRef,
    openPanel: () => setOpen(true),
    closePanel: () => setOpen(false),
    /**
     * Closes the panel and keeps focus in the box, before the pressed button goes away. On a touch
     * screen that is the box itself: in the field, focus would bring the keyboard up over the recipes.
     */
    closeToBox: () => {
      const isTouch = window.matchMedia('(pointer: coarse)').matches;
      (isTouch ? boxRef : fieldRef).current?.focus();
      // After the focus, which opens the panel.
      setOpen(false);
    },
    /**
     * Focus that went to another control closes the panel. Without a new place it did not: Safari
     * takes it from the field when a button is pressed, before the click that chooses.
     */
    onBlur: (e: FocusEvent) => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    },
  };
}
