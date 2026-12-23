import { useEffect } from 'react';
import { keepScreenOn } from '../utils/screenWakeLock';

/** Keeps the phone's screen on while the recipe is open, so it can be read with floury hands. */
export function useScreenOn(): void {
  useEffect(keepScreenOn, []);
}
