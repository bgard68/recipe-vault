import { useState } from 'react';
import { getApiBearerToken } from '../api/authEntra';
import { captureApiSession } from '../api/authSessionStore';
import { stopAllShares } from '../api/shareApi';
import { reportError } from '../utils/errors';
import { shareProblem } from '../utils/shareProblems';
import { useSessionRuns } from './useSessionRuns';

const API = { getToken: getApiBearerToken };

/**
 * Stops every link the user has shared. It belongs to the session the account window opened in:
 * after that ends nothing more is sent, and a late answer is dropped.
 */
export function useStopAllSharing() {
  const [isCurrent] = useState(() => captureApiSession());
  const runs = useSessionRuns(() => isCurrent);
  const [problem, setProblem] = useState<string | null>(null);

  /** True once the server has said that every link is off; false after a failure or a second click. */
  const stopAll = async (): Promise<boolean> => {
    const run = runs.begin('stop-all');
    if (!run) return false;
    setProblem(null);
    try {
      await stopAllShares({ isSessionCurrent: isCurrent }, API);
      return isCurrent();
    } catch (err) {
      // The next person must not read about this failure.
      if (!isCurrent()) return false;
      reportError('Stop all sharing', err);
      // Not "nothing changed", even after a refusal: an earlier try may have stopped some of them.
      setProblem(`We could not stop all sharing. ${shareProblem(err)} Some of your links may still work.`);
      return false;
    } finally {
      runs.end(run);
    }
  };

  return { stopping: runs.active.has('stop-all'), problem, clearProblem: () => setProblem(null), stopAll };
}
