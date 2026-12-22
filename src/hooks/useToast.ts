import { useCallback, useEffect, useRef, useState } from 'react';

const MIN_TOAST_MS = 3200;
// About 15 characters a second, a slow reading pace: a failed import says in a few sentences what
// is missing and what to do, and that must not vanish half read.
const TOAST_MS_PER_CHARACTER = 65;

/** A status message that clears itself after a few seconds, longer for a longer message. */
export function useToast() {
  const [toast, setToast] = useState<string | null>(null);

  const timer = useRef<number | undefined>(undefined);

  const showToast = useCallback((message: string) => {
    // The older message's timer would cut this one short, even one with the same text.
    window.clearTimeout(timer.current);
    setToast(message);
    timer.current = window.setTimeout(
      () => setToast(null),
      Math.max(MIN_TOAST_MS, message.length * TOAST_MS_PER_CHARACTER)
    );
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return { toast, showToast };
}
