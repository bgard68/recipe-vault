import { useEffect, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import { emptyDeletedRecipes, listDeletedRecipes, removeDeletedRecipe } from '../api/deletedRecipesApi';
import type { DeletedRecipeEntry, DeletedRecipeList, RestoreDeleted } from '../types/deletedRecipe';
import {
  ALL_DELETED,
  goneText,
  isGoneElsewhere,
  LIST_CHANGED,
  notAllRemovedText,
  notLoadedText,
  notReadAgainText,
  notRemovedText,
  removedText,
  restoredText,
  restoreFailedText,
} from '../utils/deletedMessages';
import { reportError } from '../utils/errors';
import { useSessionRuns } from './useSessionRuns';

type Loaded = { status: 'loading' } | { status: 'failed'; problem: string } | ({ status: 'ready' } & DeletedRecipeList);

/** Why the last action failed, and the row it is shown under; null for "Delete all". */
interface Problem {
  deletedId: string | null;
  text: string;
}

interface UseRecentlyDeletedOptions {
  /** Puts a recipe back, in the recipe list too. */
  restore: RestoreDeleted;
  /** Reads the recipe list again, after another device has put one back or removed it. */
  refreshRecipes: () => void;
}

const LOADING: Loaded = { status: 'loading' };

/**
 * The list of Recently deleted and its actions, for as long as its window is open. One action at a time, all
 * of them in the session the window opened in: after that ends nothing starts, and a late answer is dropped.
 */
export function useRecentlyDeleted({ restore, refreshRecipes }: UseRecentlyDeletedOptions) {
  const [isCurrent] = useState(() => captureApiSession());
  const runs = useSessionRuns(() => isCurrent);
  const [list, setList] = useState<Loaded>(LOADING);
  const [reads, setReads] = useState(0);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const isWanted = () => !controller.signal.aborted && isCurrent();
    const read = async () => {
      try {
        const found = await listDeletedRecipes(controller.signal);
        if (isWanted()) setList({ status: 'ready', ...found });
      } catch (err) {
        // Closed or signed out meanwhile: nobody waits for the answer.
        if (!isWanted()) return;
        reportError('List the deleted recipes', err);
        setList({ status: 'failed', problem: notLoadedText(err) });
      }
    };
    void read();
    return () => controller.abort();
  }, [reads, isCurrent]);

  const reload = () => {
    setList(LOADING);
    setReads((count) => count + 1);
  };

  /** Runs one action unless another one runs. */
  const act = async (action: () => Promise<void>) => {
    if (!isCurrent()) return;
    const run = runs.begin('recently-deleted');
    if (!run) return;
    setDone('');
    setProblem(null);
    try {
      await action();
    } finally {
      runs.end(run);
      setRestoringId(null);
    }
  };

  const takeOut = ({ deletedId }: DeletedRecipeEntry, text: string) => {
    setList((now) =>
      // There is room again. Should the API still call it full by its size, it says so at the next opening.
      now.status === 'ready'
        ? { ...now, recipes: now.recipes.filter((one) => one.deletedId !== deletedId), full: false }
        : now
    );
    setDone(text);
  };

  const fail = (entry: DeletedRecipeEntry, doing: string, err: unknown, text: string) => {
    // The next person must not read about this failure.
    if (!isCurrent()) return;
    if (isGoneElsewhere(err)) {
      takeOut(entry, goneText(entry.title));
      refreshRecipes();
      return;
    }
    reportError(doing, err);
    setProblem({ deletedId: entry.deletedId, text });
  };

  const putBack = (entry: DeletedRecipeEntry) =>
    act(async () => {
      setRestoringId(entry.deletedId);
      try {
        const restored = await restore(entry);
        if (restored && isCurrent()) takeOut(entry, restoredText(entry.title, restored.newId));
      } catch (err) {
        fail(entry, 'Restore a deleted recipe', err, restoreFailedText(err, 'Not restored.'));
      }
    });

  const remove = (entry: DeletedRecipeEntry) =>
    act(async () => {
      try {
        await removeDeletedRecipe(entry.deletedId);
        if (isCurrent()) takeOut(entry, removedText(entry.title));
      } catch (err) {
        fail(entry, 'Delete a recipe forever', err, notRemovedText(err));
      }
    });

  /** What is left after "Delete all" failed. Null when that cannot be read: what is on screen then stays. */
  const readWhatIsLeft = async (): Promise<DeletedRecipeList | null> => {
    try {
      return await listDeletedRecipes();
    } catch (err) {
      if (isCurrent()) reportError('List the deleted recipes', err);
      return null;
    }
  };

  const emptyList = async () => {
    let failure: string | null = null;
    let left: DeletedRecipeList | null = { recipes: [], full: false };
    try {
      await emptyDeletedRecipes();
    } catch (err) {
      if (!isCurrent()) return;
      reportError('Delete all deleted recipes forever', err);
      left = await readWhatIsLeft();
      failure = notAllRemovedText(err, left !== null);
    }
    if (!isCurrent()) return;
    if (left) setList({ status: 'ready', ...left });
    // Only the answer was lost when nothing is left.
    if (left?.recipes.length === 0) setDone(ALL_DELETED);
    else if (failure) setProblem({ deletedId: null, text: failure });
  };

  /**
   * The request names no recipes, so the list is read again first, and nothing is deleted when it holds a
   * recipe that was not on screen at the yes: `askAgain` is then called, if there is more than one to ask about.
   * A recipe that another device deletes between this read and the request is still erased unseen. Only an API
   * that is told the IDs could keep it.
   */
  const removeAll = (askAgain: () => void) =>
    act(async () => {
      const shown = new Set(list.status === 'ready' ? list.recipes.map((one) => one.deletedId) : []);
      let found: DeletedRecipeList;
      try {
        found = await listDeletedRecipes();
      } catch (err) {
        // Signed out meanwhile: the next person must not read about this failure.
        if (!isCurrent()) return;
        reportError('List the deleted recipes', err);
        setProblem({ deletedId: null, text: notReadAgainText(err) });
        return;
      }
      if (!isCurrent()) return;
      setList({ status: 'ready', ...found });
      if (found.recipes.some((one) => !shown.has(one.deletedId))) {
        setDone(LIST_CHANGED);
        // One alone has only the button in its row.
        if (found.recipes.length > 1) askAgain();
      } else if (found.recipes.length === 0) setDone(ALL_DELETED);
      else await emptyList();
    });

  return {
    list,
    /** For the status line. */
    status: list.status === 'loading' ? 'Loading…' : done,
    problem,
    busy: runs.active.size > 0,
    restoringId,
    reload,
    putBack,
    remove,
    removeAll,
  };
}
