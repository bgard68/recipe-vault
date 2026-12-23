import { useEffect, useState } from 'react';
import { getApiBearerToken } from '../api/authEntra';
import { captureApiSession } from '../api/authSessionStore';
import { createShare, getShareState, stopShare, wasOvertaken, wasRefused } from '../api/shareApi';
import { reportError } from '../utils/errors';
import { buildShareLink } from '../utils/shareLink';
import { shareProblem } from '../utils/shareProblems';
import { useSessionRuns } from './useSessionRuns';

const API = { getToken: getApiBearerToken };

/** 'unknown': the server did not say, so the dialog must not say "on" or "off". */
export type ShareStatus = 'checking' | 'on' | 'off' | 'unknown';

interface ShareState {
  status: ShareStatus;
  /** Only straight after it was made: the server keeps a hash of its token, not the link. */
  link: string | null;
  problem: string | null;
}

const reason = (err: unknown) => shareProblem(err, 'The recipe was not found. It may have been deleted.');

/**
 * Sharing one recipe: whether it is on, the link just made, and the actions. Everything belongs to
 * the session the dialog opened in. After that ends no request is sent, a late answer is dropped,
 * and `ended` tells the dialog to show nothing: a link must not reach the next person.
 */
export function useShareLink(recipeId: string) {
  const [isCurrent] = useState(() => captureApiSession());
  const runs = useSessionRuns(() => isCurrent);
  const [doing, setDoing] = useState<'create' | 'stop' | null>(null);
  const [state, setState] = useState<ShareState>({ status: 'checking', link: null, problem: null });
  const [checks, setChecks] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      try {
        const shared = await getShareState(recipeId, { isSessionCurrent: isCurrent, signal: controller.signal }, API);
        if (controller.signal.aborted || !isCurrent()) return;
        setState((s) => ({ status: shared ? 'on' : 'off', link: shared ? s.link : null, problem: null }));
      } catch (err) {
        // Nobody is waiting for this answer any more: the dialog closed or the session ended.
        if (controller.signal.aborted || !isCurrent()) return;
        reportError('Check sharing', err);
        const problem = `We could not check whether this recipe is shared. ${reason(err)}`;
        setState((s) => ({ ...s, status: 'unknown', problem }));
      }
    };
    void check();
    return () => controller.abort();
  }, [recipeId, checks, isCurrent]);

  const checkAgain = () => {
    setState((s) => ({ ...s, status: 'checking', problem: null }));
    setChecks((n) => n + 1);
  };

  /** What the server says now, after a request that may or may not have done its work. */
  const statusNow = async (): Promise<ShareStatus> => {
    try {
      return (await getShareState(recipeId, { isSessionCurrent: isCurrent, maxAttempts: 1 }, API)) ? 'on' : 'off';
    } catch (err) {
      // The action's own failure is already being shown; this only leaves the state unknown.
      reportError('Check sharing', err);
      return 'unknown';
    }
  };

  /** One action at a time. Its result is dropped when its session has ended. */
  const act = async (
    what: 'create' | 'stop',
    action: () => Promise<ShareState>,
    failed: (err: unknown) => Promise<ShareState>
  ) => {
    const run = runs.begin('share');
    if (!run) return;
    setDoing(what);
    setState((s) => ({ ...s, problem: null }));
    try {
      const next = await action().catch(async (err: unknown) => {
        // The next person must not read about this failure.
        if (!isCurrent()) return null;
        reportError(what === 'create' ? 'Make a share link' : 'Stop sharing', err);
        return await failed(err);
      });
      if (next && isCurrent()) setState(next);
    } finally {
      runs.end(run);
      setDoing(null);
    }
  };

  const createLink = () =>
    act(
      'create',
      async () => {
        const token = await createShare(recipeId, { isSessionCurrent: isCurrent }, API);
        return { status: 'on', link: buildShareLink(window.location.origin, token), problem: null };
      },
      async (err) => {
        const problem = `We could not make a link. ${reason(err)}`;
        if (wasRefused(err)) return { ...state, problem };
        // The server may have made a link that never arrived, which replaces the earlier one.
        const replaced = state.status === 'on' ? ' The earlier link may have stopped working.' : '';
        // The other request may still be at work, so an answer now could be out of date at once. The
        // dialog says that it does not know and offers to check.
        const status = wasOvertaken(err) ? 'unknown' : await statusNow();
        return { status, link: null, problem: problem + replaced };
      }
    );

  const stopSharing = () =>
    act(
      'stop',
      async () => {
        await stopShare(recipeId, { isSessionCurrent: isCurrent }, API);
        return { status: 'off', link: null, problem: null };
      },
      async (err) => {
        const problem = `We could not turn sharing off. ${reason(err)}`;
        if (wasRefused(err)) return { ...state, problem };
        const status = await statusNow();
        // The request worked after all, and only its answer was lost.
        if (status === 'off') return { status, link: null, problem: null };
        return { ...state, status, problem };
      }
    );

  return { ...state, doing, ended: !isCurrent(), checkAgain, createLink, stopSharing };
}
