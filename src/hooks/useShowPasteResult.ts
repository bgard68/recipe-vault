import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * After a paste has filled the recipe form: puts the focus in the title and brings the result
 * message, which is above it, into view. `scrollRef` goes on the form's scrolling part.
 */
export function useShowPasteResult(formRef: RefObject<HTMLFormElement | null>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // The paste box is still open when the title takes focus, so the scroll to the top waits for
  // the render that closes it and shows the message.
  const [fills, setFills] = useState(0);
  useEffect(() => {
    if (fills > 0 && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [fills]);

  const showPasteResult = () => {
    formRef.current
      ?.querySelector<HTMLInputElement>('input[name="title"]')
      ?.focus({ preventScroll: true });
    setFills((n) => n + 1);
  };

  return { scrollRef, showPasteResult };
}
