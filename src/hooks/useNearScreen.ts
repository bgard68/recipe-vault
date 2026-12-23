import { useEffect, useState, type RefObject } from 'react';

/** How far below or above the screen counts as near: about one row of recipe cards. */
const MARGIN = '300px';

/** False until the element is on the screen or near it, and true from then on. */
export function useNearScreen(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: MARGIN }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near, ref]);
  return near;
}
