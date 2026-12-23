import { useRef, type MouseEvent } from 'react';

/**
 * Handlers for a dialog's backdrop: a click on it closes the dialog, unless the press began inside
 * the panel. A text selection dragged out of the panel and released over the backdrop ends in a
 * click on the backdrop, and is not a request to close.
 *
 * A click that no press came before (assistive technology sends such clicks) still closes. The
 * panel must not stop the click: a press that ended inside it would then be remembered.
 */
export function useBackdropClose(onClose: () => void) {
  const pressBeganInside = useRef(false);
  return {
    onMouseDown: (e: MouseEvent) => {
      pressBeganInside.current = e.target !== e.currentTarget;
    },
    onClick: (e: MouseEvent) => {
      const dragged = pressBeganInside.current;
      pressBeganInside.current = false;
      if (e.target === e.currentTarget && !dragged) onClose();
    },
  };
}
