import { useCallback, useEffect, useRef, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import { listPublications, saveBuiltIns, savePublication } from '../api/publicationsApi';
import { getPublicRecipes, reloadPublicRecipes } from '../api/publicRecipesStore';
import type { BuiltInChange, Publication, PublicationChoices, PublicationList } from '../types/publicRecipe';
import { ANOTHER_RUNS } from '../utils/demoActionText';
import { reportError } from '../utils/errors';
import { isOutdated, notUpdatedText, publicationProblem } from '../utils/publicationMessages';
import { stopsPhotosToo } from '../utils/photoTransfers';
import { useSessionRuns, type SessionRun } from './useSessionRuns';

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; problem: string }
  | ({ status: 'ready' } & PublicationList);

/** What reading the list came to. Null when nobody waits for it any more. */
type ListRead = { list: PublicationList } | { error: unknown } | null;

/** Its session has ended or another action runs, so say nothing. */
interface Dropped {
  outcome: 'dropped';
}

/** What came of one action on one recipe. */
export type ActionResult =
  | { outcome: 'done'; text: string }
  | { outcome: 'failed'; text: string; error: unknown }
  | Dropped;

/** What came of "Update the demo". */
interface DemoUpdate {
  outcome: 'done';
  updated: readonly Publication[];
  /** Why each of the others was not updated, by recipe id. */
  failures: ReadonlyMap<string, string>;
  /** Refused, because the notes or photo changed a moment ago: to be opened. */
  outdated: ReadonlySet<string>;
}
type DemoUpdateResult = DemoUpdate | { outcome: 'notRead'; problem: string } | Dropped;

/** The recipe that is being updated. `total` is 0 until it is known what there is to update. */
export interface UpdateProgress {
  done: number;
  total: number;
  title: string;
}

/** A recipe that is to be published as it is now, with what may go out of it. */
export interface ToPublish {
  recipeId: string;
  title: string;
  choices: PublicationChoices;
}

/** How long an action waits for links that the app is saving by itself. */
export const LINKING_WAIT_MS = 10_000;

const ACTION = 'action';
const LINKING = 'linking';
const DROPPED: Dropped = { outcome: 'dropped' };
const LOADING: Loaded = { status: 'loading' };

/**
 * Which of the owner's recipes are public, and the actions on them. Read anew each time the page is
 * `shown`, because an edit anywhere changes what counts as changed. One action at a time, each in the
 * session it was started in: after that ends nothing more is sent, and its result is dropped.
 */
export function usePublications(shown: boolean) {
  const [loaded, setLoaded] = useState<Loaded>(LOADING);
  const [reads, setReads] = useState(0);
  const runs = useSessionRuns(captureApiSession);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  /** How many changes the API has confirmed: a read begun before one of them is out of date. */
  const changes = useRef(0);
  /** What the app does by itself at the moment, or did last. */
  const linking = useRef<Promise<unknown>>(Promise.resolve());

  /** Reads the list again. When that fails, what is on screen stays, and the caller says why. */
  const readAgain = useCallback(async (isCurrent: () => boolean, signal?: AbortSignal): Promise<ListRead> => {
    try {
      for (;;) {
        const before = changes.current;
        const list = await listPublications({ isSessionCurrent: isCurrent, signal });
        if (signal?.aborted || !isCurrent()) return null;
        if (changes.current !== before) continue;
        setLoaded({ status: 'ready', ...list });
        return { list };
      }
    } catch (err) {
      // Closed or signed out meanwhile: nobody waits for the answer.
      if (signal?.aborted || !isCurrent()) return null;
      reportError('List the public recipes', err);
      return { error: err };
    }
  }, []);

  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    const read = async () => {
      const result = await readAgain(captureApiSession(), controller.signal);
      if (result && 'error' in result) setLoaded({ status: 'failed', problem: publicationProblem(result.error) });
    };
    setLoaded(LOADING);
    void read();
    return () => {
      controller.abort();
      setLoaded(LOADING);
    };
  }, [shown, reads, readAgain]);

  const runAs = async <T>(key: string, action: (run: SessionRun) => Promise<T>): Promise<T | Dropped> => {
    const run = runs.begin(key);
    if (!run) return DROPPED;
    try {
      const result = await action(run);
      // The demo was open in this page before: it is to show the change without a reload.
      if (getPublicRecipes() !== null) void reloadPublicRecipes();
      return run.isCurrent() ? result : DROPPED;
    } finally {
      runs.end(run);
    }
  };

  /** Runs one action of the owner's unless another one runs. It has to wait for `linkingDone` before it sends. */
  const act = <T>(action: (run: SessionRun) => Promise<T>) => runAs(ACTION, action);

  /** Runs what the app does by itself, and only while the owner does nothing. */
  const linkByItself = async (action: (run: SessionRun) => Promise<void>): Promise<void | Dropped> => {
    if (runs.isRunning(ACTION)) return DROPPED;
    const running = runAs(LINKING, action);
    linking.current = running;
    return await running;
  };

  /** False when what the app does by itself takes too long. The owner did not ask for it, so an action waits. */
  const linkingDone = async (): Promise<boolean> => {
    if (!runs.isRunning(LINKING)) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LINKING_WAIT_MS);
    });
    try {
      await Promise.race([linking.current, limit]);
    } finally {
      clearTimeout(timer);
    }
    return !runs.isRunning(LINKING);
  };

  /** Shows what the API has just confirmed. */
  const show = (change: (publications: Publication[]) => Publication[]) => {
    changes.current += 1;
    setLoaded((now) => (now.status === 'ready' ? { ...now, publications: change(now.publications) } : now));
  };

  /** Saves one and shows it as the API answered. Throws what the request threw. */
  const send = async (recipeId: string, choices: PublicationChoices, { isCurrent }: SessionRun) => {
    const saved = await savePublication(recipeId, choices, { isSessionCurrent: isCurrent });
    if (isCurrent()) {
      show((all) =>
        all.some((one) => one.recipeId === recipeId)
          ? all.map((one) => (one.recipeId === recipeId ? saved : one))
          : [...all, saved]
      );
      // The API turns the app's recipe on that this one stands for.
      if (saved.inDemo) {
        setLoaded((now) =>
          now.status === 'ready' && now.builtIns
            ? { ...now, builtIns: now.builtIns.map((one) => (one.recipeId === recipeId ? { ...one, hidden: false } : one)) }
            : now
        );
      }
    }
    return saved;
  };

  /** Changes links, and shows them as the API answered. Throws what the request threw. */
  const sendLinks = async (links: readonly BuiltInChange[], { isCurrent }: SessionRun) => {
    const builtIns = await saveBuiltIns(links, { isSessionCurrent: isCurrent });
    if (!isCurrent()) return;
    changes.current += 1;
    setLoaded((now) => (now.status === 'ready' ? { ...now, builtIns } : now));
  };

  /** Sends these one after the other. Null once the session has ended. */
  const sendEach = async (toSend: readonly ToPublish[], run: SessionRun) => {
    const updated: Publication[] = [];
    const failures = new Map<string, string>();
    const outdated = new Set<string>();
    for (const [index, one] of toSend.entries()) {
      if (!run.isCurrent()) return null;
      setProgress({ done: index, total: toSend.length, title: one.title });
      try {
        updated.push(await send(one.recipeId, one.choices, run));
      } catch (err) {
        if (!run.isCurrent()) return null;
        reportError('Update the demo', err);
        if (isOutdated(err)) outdated.add(one.recipeId);
        else failures.set(one.recipeId, notUpdatedText(err));
        // The rest would fail the same way, as slowly.
        if (stopsPhotosToo(err)) {
          for (const { recipeId } of toSend.slice(index + 1)) failures.set(recipeId, 'Not tried yet.');
          break;
        }
      }
    }
    return { updated, failures, outdated };
  };

  /**
   * Updates those that `pick` names, as it says. The list it gets is read first: it may have changed on
   * another device since the page was opened.
   */
  const updateAll = (pick: (list: PublicationList) => readonly ToPublish[]) =>
    act<DemoUpdateResult>(async (run) => {
      try {
        setProgress({ done: 0, total: 0, title: '' });
        if (!(await linkingDone())) return { outcome: 'notRead', problem: ANOTHER_RUNS };
        const read = await readAgain(run.isCurrent);
        if (!read) return DROPPED;
        if ('error' in read) return { outcome: 'notRead', problem: publicationProblem(read.error) };
        const toSend = pick(read.list);
        const wanted = new Map(toSend.map(({ recipeId, choices }) => [recipeId, choices]));
        const isPublic = new Set(read.list.publications.map(({ recipeId }) => recipeId));
        const sent = await sendEach(toSend, run);
        if (!sent) return DROPPED;
        const { updated, failures, outdated } = sent;
        if (failures.size > 0 || outdated.size > 0) {
          const again = await readAgain(run.isCurrent);
          if (!again) return DROPPED;
          // One whose answer was lost can have been updated all the same.
          for (const recipeId of 'list' in again ? [...failures.keys()] : []) {
            const now = 'list' in again && again.list.publications.find((one) => one.recipeId === recipeId);
            // One that was not public and still is not was not updated; one that was is none to update now.
            // Nor was one that was to come into the demo and is not there.
            if (now ? now.changed || (wanted.get(recipeId)?.inDemo && !now.inDemo) : !isPublic.has(recipeId)) continue;
            failures.delete(recipeId);
            if (now) updated.push(now);
          }
        }
        return { outcome: 'done', updated, failures, outdated };
      } finally {
        setProgress(null);
      }
    });

  return {
    ...loaded,
    publications: loaded.status === 'ready' ? loaded.publications : [],
    /** Null while they are not known, also because the API is too old to say. */
    builtIns: loaded.status === 'ready' ? (loaded.builtIns ?? null) : null,
    /** An action of the owner's runs. */
    busy: runs.active.has(ACTION),
    /** The app links recipes by itself. Nothing on screen has to wait for it: an action does. */
    linking: runs.active.has(LINKING),
    /** How far updateAll is; null when it does not run. */
    progress,
    reload: () => setReads((n) => n + 1),
    readAgain,
    /** For useDemoActions: one action at a time, and its requests. */
    requests: { act, linkByItself, linkingDone, send, sendLinks, show },
    updateAll,
    /** For the end of a session. */
    forget: () => {
      setLoaded(LOADING);
      setProgress(null);
    },
  };
}

export type Publications = ReturnType<typeof usePublications>;
