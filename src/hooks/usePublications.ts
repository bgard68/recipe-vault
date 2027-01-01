import { useCallback, useEffect, useRef, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import { listPublications, removePublication, savePublication } from '../api/publicationsApi';
import { getPublicRecipes, reloadPublicRecipes } from '../api/publicRecipesStore';
import type { Publication, PublicationChoices, PublicationList } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { reportError } from '../utils/errors';
import {
  failedText,
  isOutdated,
  needsALook,
  notUpdatedText,
  publicationProblem,
  publicNowText,
  removedText,
} from '../utils/publicationMessages';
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
export interface DemoUpdate {
  outcome: 'done';
  updated: readonly Publication[];
  /** Why each of the others was not updated, by recipe id. */
  failures: ReadonlyMap<string, string>;
  /** Refused, because the notes or photo changed a moment ago: to be opened. */
  outdated: ReadonlySet<string>;
}
export type DemoUpdateResult = DemoUpdate | { outcome: 'notRead'; problem: string } | Dropped;

/** The recipe that is being updated. `total` is 0 until it is known what there is to update. */
export interface UpdateProgress {
  done: number;
  total: number;
  title: string;
}

const DROPPED: Dropped = { outcome: 'dropped' };
const LOADING: Loaded = { status: 'loading' };

/**
 * Which of the owner's recipes are public, and the actions on them. Read anew each time the page is
 * `shown`, because an edit anywhere changes what counts as changed. One action at a time, each in the
 * session it was started in: after that ends nothing more is sent, and its result is dropped.
 */
export function usePublications(shown: boolean, recipes: readonly Recipe[]) {
  const [loaded, setLoaded] = useState<Loaded>(LOADING);
  const [reads, setReads] = useState(0);
  const runs = useSessionRuns(captureApiSession);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  /** How many changes the API has confirmed: a read begun before one of them is out of date. */
  const changes = useRef(0);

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

  /** Runs one action unless another one runs. */
  const act = async <T>(action: (run: SessionRun) => Promise<T>): Promise<T | Dropped> => {
    const run = runs.begin('publications');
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
    }
    return saved;
  };

  const notesOf = (recipeId: string) => recipes.find(({ id }) => id === recipeId)?.notes;

  /** Also when its public notes cannot be named in the request, because this list does not have the recipe. */
  const mustBeOpened = (one: Publication) =>
    needsALook(one) || (one.includesNotes && notesOf(one.recipeId) === undefined);

  /**
   * The choices it has now, to send again. Only for one that need not be opened: its notes and photo are
   * the public ones. Should this list hold other notes, the API refuses them, and it is opened after all.
   */
  const choicesOf = ({ recipeId, inDemo, forNewAccounts, includesNotes, photo }: Publication): PublicationChoices => ({
    inDemo,
    forNewAccounts,
    notes: includesNotes ? (notesOf(recipeId) ?? null) : null,
    photo,
  });

  /** For the owner; the list is read again, because the request may have done its work all the same. */
  const failure = async (title: string, doing: string, error: unknown, { isCurrent }: SessionRun): Promise<ActionResult> => {
    // The next person must not read about this failure.
    if (!isCurrent()) return DROPPED;
    reportError(`Public recipes: ${doing}`, error);
    await readAgain(isCurrent);
    return { outcome: 'failed', text: failedText(title, doing, error), error };
  };

  /** Makes a recipe public, or replaces what is public of it, with choices the owner made in the window. */
  const publish = (recipe: Recipe, choices: PublicationChoices, isPublic: boolean) =>
    act<ActionResult>(async (run) => {
      try {
        const { title } = await send(recipe.id, choices, run);
        return { outcome: 'done', text: isPublic ? `"${title}" is updated.` : publicNowText(title) };
      } catch (err) {
        return await failure(recipe.title, isPublic ? 'update it' : 'make it public', err, run);
      }
    });

  const remove = ({ recipeId, title }: Publication) =>
    act<ActionResult>(async (run) => {
      try {
        await removePublication(recipeId, { isSessionCurrent: run.isCurrent });
        if (run.isCurrent()) show((all) => all.filter((one) => one.recipeId !== recipeId));
        return { outcome: 'done', text: removedText(title) };
      } catch (err) {
        return await failure(title, 'remove it', err, run);
      }
    });

  /** Sends these one after the other. Null once the session has ended. */
  const sendEach = async (toSend: readonly Publication[], run: SessionRun) => {
    const updated: Publication[] = [];
    const failures = new Map<string, string>();
    const outdated = new Set<string>();
    for (const [index, one] of toSend.entries()) {
      if (!run.isCurrent()) return null;
      setProgress({ done: index, total: toSend.length, title: one.title });
      try {
        updated.push(await send(one.recipeId, choicesOf(one), run));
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
   * Updates every changed one whose new content holds no notes or photo that the owner has yet to see. The
   * list is read first: it may have changed on another device since the page was opened.
   */
  const updateAll = () =>
    act<DemoUpdateResult>(async (run) => {
      try {
        setProgress({ done: 0, total: 0, title: '' });
        const read = await readAgain(run.isCurrent);
        if (!read) return DROPPED;
        if ('error' in read) return { outcome: 'notRead', problem: publicationProblem(read.error) };
        const sent = await sendEach(read.list.publications.filter((one) => one.changed && !mustBeOpened(one)), run);
        if (!sent) return DROPPED;
        const { updated, failures, outdated } = sent;
        if (failures.size > 0 || outdated.size > 0) {
          const again = await readAgain(run.isCurrent);
          if (!again) return DROPPED;
          // One whose answer was lost can have been updated all the same.
          for (const recipeId of 'list' in again ? [...failures.keys()] : []) {
            const now = 'list' in again && again.list.publications.find((one) => one.recipeId === recipeId);
            if (now && now.changed) continue;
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
    busy: runs.active.size > 0,
    /** How far updateAll is; null when it does not run. */
    progress,
    reload: () => setReads((n) => n + 1),
    readAgain,
    mustBeOpened,
    publish,
    remove,
    updateAll,
    /** For the end of a session. */
    forget: () => {
      setLoaded(LOADING);
      setProgress(null);
    },
  };
}

export type Publications = ReturnType<typeof usePublications>;
