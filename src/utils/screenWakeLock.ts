/**
 * How long the screen stays on after the last touch, key or scroll: long enough for most waits
 * between two steps, and short enough that a phone left lying open does not run its battery down.
 */
export const SCREEN_ON_MS = 20 * 60_000;

/**
 * Keeps the screen on (Screen Wake Lock API) until the returned function is called, or until
 * nobody has touched the page for SCREEN_ON_MS; the next touch starts it again. Does nothing in a
 * browser without the API.
 */
export function keepScreenOn(): () => void {
  if (!('wakeLock' in navigator)) return () => {};

  let wanted = true;
  let lock: WakeLockSentinel | null = null;
  let asking = false;
  let refused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const release = () => {
    const held = lock;
    lock = null;
    held?.release().catch(() => {
      // Only the browser can fail here, and it drops the lock itself when the page is hidden or
      // closed. There is nothing to tell the user and nothing left to undo.
    });
  };

  const ask = async () => {
    if (lock || asking || refused || !wanted || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const granted = await navigator.wakeLock.request('screen');
      lock = granted;
      // The browser takes it back when the page is hidden, and may do so when the battery is low.
      granted.addEventListener('release', () => {
        if (lock === granted) lock = null;
      });
      // The recipe was closed, or left alone for too long, while the browser was answering.
      if (!wanted) release();
    } catch {
      // request() rejects when the battery is low, in power saving, by a setting, when the page was
      // just hidden, and in Safari before the first tap. The screen then goes dark as it always
      // did, so the user has lost nothing and is not told. The next tap or key asks again.
      refused = true;
    } finally {
      asking = false;
    }
  };

  const stayOn = () => {
    wanted = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      wanted = false;
      release();
    }, SCREEN_ON_MS);
    void ask();
  };
  /** A tap or a key, which Safari needs. Scrolling does not ask again: it would do so all the time. */
  const onPress = () => {
    refused = false;
    stayOn();
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') onPress();
  };

  // Capture: a scroll inside the recipe window does not bubble, and some buttons stop their events.
  document.addEventListener('pointerup', onPress, true);
  document.addEventListener('keydown', onPress, true);
  document.addEventListener('scroll', stayOn, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  stayOn();

  return () => {
    wanted = false;
    clearTimeout(timer);
    document.removeEventListener('pointerup', onPress, true);
    document.removeEventListener('keydown', onPress, true);
    document.removeEventListener('scroll', stayOn, true);
    document.removeEventListener('visibilitychange', onVisibility);
    release();
  };
}
