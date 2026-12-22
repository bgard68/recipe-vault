import { useEffect, useState } from 'react';
import { readSharedRecipe, type SharedRecipeAnswer } from '../api/shareApi';
import { reportError } from '../utils/errors';
import { isShareToken } from '../utils/shareLink';

export type SharedRecipeState = { kind: 'loading' } | SharedRecipeAnswer;

/** After this long without an answer the page says why, as useSession does at start-up. */
const SLOW_AFTER_MS = 5000;

/**
 * The recipe behind a share link. Mount it afresh for another token. `slow` turns true when the
 * API seems to be starting.
 */
export function useSharedRecipe(token: string) {
  const [state, setState] = useState<SharedRecipeState>(() => ({ kind: isShareToken(token) ? 'loading' : 'gone' }));
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!isShareToken(token)) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const saySlow = () => {
      if (!signal.aborted) setSlow(true);
    };
    const timer = setTimeout(saySlow, SLOW_AFTER_MS);
    const load = async () => {
      try {
        const answer = await readSharedRecipe(token, { signal, onWaiting: saySlow });
        if (!signal.aborted) setState(answer);
      } catch (err) {
        // The page moved on to another link or closed, and aborted this request.
        if (signal.aborted) return;
        reportError('Load the shared recipe', err);
        setState({ kind: 'failed' });
      } finally {
        clearTimeout(timer);
      }
    };
    void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, tries]);

  const retry = () => {
    setSlow(false);
    setState({ kind: 'loading' });
    setTries((n) => n + 1);
  };

  return { state, slow, retry };
}
