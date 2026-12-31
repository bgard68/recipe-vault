/** Any of these may be the user scrolling, who is not held back. */
const USER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/** Browsers restore the place a moment after they change the history entry. */
const RESTORE_MS = 1000;

/**
 * Goes to the top of the page after a window was closed, and stays there. Closing it leaves its
 * history entry (backSteps.ts), and the browser then scrolls to where the page was when the window
 * opened, some time after its popstate: Chrome also when that asks for no scrolling.
 *
 * Returns what ends it early.
 */
export function keepPageAtTop(): () => void {
  const toTop = () => {
    if (window.scrollY !== 0) window.scrollTo(0, 0);
  };
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener('scroll', toTop);
    for (const type of USER_INPUT) window.removeEventListener(type, stop, true);
  };
  const timer = window.setTimeout(stop, RESTORE_MS);
  window.addEventListener('scroll', toTop);
  for (const type of USER_INPUT) window.addEventListener(type, stop, { capture: true, passive: true });
  window.scrollTo(0, 0);
  return stop;
}
