import { useEffect, useRef } from 'react';
import { addBackStep } from '../utils/backSteps';

/**
 * Lets the browser's Back close this window (or view, or menu) while `open` is true. `close` returns
 * false when it stays open instead, because it is busy or the user chose to keep it.
 */
export function useBackStep(close: () => boolean | void, open = true): void {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });

  useEffect(() => {
    if (!open) return;
    return addBackStep(() => latest.current() !== false);
  }, [open]);
}
