import { useEffect, useRef, useState } from 'react';
import type { PublicationList } from '../types/publicRecipe';
import { ANOTHER_RUNS, notChangedText } from '../utils/demoActionText';
import { reportError } from '../utils/errors';
import { mayHaveBeenSaved } from '../utils/importMessage';
import type { ActionResult, Publications } from './usePublications';
import type { SessionRun } from './useSessionRuns';

export interface DemoAction {
  send: (run: SessionRun) => Promise<unknown>;
  /** Whether a list read later shows that it was done, although its answer was lost. */
  isDone: (list: PublicationList) => boolean;
  /** Asked for once `send` is done. */
  readonly text: string;
}

/** Thrown by an action that has sent nothing, so that nobody is told that it is unclear. `text` says why. */
export class NotSentError extends Error {
  constructor(
    readonly text: string,
    readonly cause?: unknown
  ) {
    super(text);
    this.name = 'NotSentError';
  }
}

/** What "Update all" came to. */
export type UpdatedAll = { updated: number; failed: number } | { problem: string };

interface UseRowResultsOptions {
  /** The page "Manage demo" is open. Elsewhere, what went wrong is said in passing. */
  onPage: boolean;
  publications: Publications;
  notify: (text: string) => void;
}

const NO_FAILURES: ReadonlyMap<string, string> = new Map();

/** Which row of "Manage demo" an action runs for, and why each that failed did, by the ID of the row. */
export function useRowResults({ onPage, publications, notify }: UseRowResultsOptions) {
  const { requests, readAgain } = publications;
  const [working, setWorking] = useState<string | null>(null);
  const [failures, setFailures] = useState(NO_FAILURES);
  const [updated, setUpdated] = useState<UpdatedAll | null>(null);
  const showsPage = useRef(onPage);
  const forget = () => {
    setFailures(NO_FAILURES);
    setUpdated(null);
  };
  useEffect(() => {
    showsPage.current = onPage;
    if (!onPage) forget();
  }, [onPage]);

  /** Runs the action unless another one runs. */
  const perform = (rowId: string, action: DemoAction) =>
    requests.act<ActionResult>(async (run) => {
      setWorking(rowId);
      setUpdated(null);
      setFailures((now) => new Map([...now].filter(([id]) => id !== rowId)));
      try {
        const mayStart = await requests.linkingDone();
        if (!run.isCurrent()) return { outcome: 'dropped' };
        if (!mayStart) throw new NotSentError(`Not changed. ${ANOTHER_RUNS}`);
        await action.send(run);
        return { outcome: 'done', text: action.text };
      } catch (err) {
        if (!run.isCurrent()) return { outcome: 'dropped' };
        // Nothing to look for in the list, and a failed read is logged where it failed.
        if (err instanceof NotSentError) return { outcome: 'failed', text: err.text, error: err };
        reportError('Manage the demo', err);
        const again = await readAgain(run.isCurrent);
        if (!again) return { outcome: 'dropped' };
        if (mayHaveBeenSaved(err) && 'list' in again && action.isDone(again.list)) {
          return { outcome: 'done', text: action.text };
        }
        return { outcome: 'failed', text: notChangedText(err), error: err };
      } finally {
        setWorking((now) => (now === rowId ? null : now));
      }
    });

  const fail = (rowId: string, title: string, text: string) => {
    if (showsPage.current) setFailures((now) => new Map([...now, [rowId, text]]));
    else notify(`“${title}”: ${text}`);
  };

  return {
    working,
    failures,
    updated,
    perform,
    fail,
    performAndSay: async (rowId: string, title: string, action: DemoAction) => {
      const result = await perform(rowId, action);
      if (result.outcome === 'done') notify(result.text);
      else if (result.outcome === 'failed') fail(rowId, title, result.text);
    },
    /** For "Update all": on the page, or in passing when the owner has gone to another view. */
    sayUpdated: (result: UpdatedAll, reasons: ReadonlyMap<string, string>, elsewhere: string) => {
      if (showsPage.current) {
        setFailures(reasons);
        setUpdated(result);
      } else if (elsewhere) notify(elsewhere);
    },
    forget,
    /** For the end of a session: nothing of it may reach the next person. */
    reset: () => {
      setWorking(null);
      forget();
    },
  };
}
