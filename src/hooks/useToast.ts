import { useCallback, useState } from 'react';

/** A short status message that clears itself after a few seconds. */
export function useToast() {
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  return { toast, showToast };
}
