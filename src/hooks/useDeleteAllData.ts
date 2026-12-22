import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { deleteAllMyData } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { errorMessage, reportError } from '../utils/errors';
import type { Recipe, StorageMode } from '../types/recipe';
import { useSessionRuns } from './useSessionRuns';

/** What the user must type, exactly, before every recipe is deleted. */
export const DELETE_ALL_CONFIRMATION = 'DELETE';

interface UseDeleteAllDataOptions {
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  setSelectedRecipe: Dispatch<SetStateAction<Recipe | null>>;
  /** Each recipe's version; all are forgotten once the recipes are gone. */
  versions: RecipeVersions;
  /**
   * Reloads the list from the server (useRecipes' fetchUserRecipes for the current session). A
   * failed delete may have stopped part-way, so the list is reloaded to show what is left.
   */
  reloadRecipes: () => void;
  /**
   * True while a recipe write is still in flight (a form save, a conflict resolved
   * with "keep mine", a duplicate, an import or a samples restore). The delete waits for it.
   */
  writesInFlight: boolean;
  /**
   * True while the recipe list is loading. The delete waits for that too: a load that read the
   * recipes before the delete would show them again after it.
   */
  listLoading?: boolean;
  /**
   * Called once every recipe is gone, before the success message: the app drops a list load that
   * started meanwhile, and the idempotency keys of saves it may have repeated.
   */
  onDeleted?: () => void;
  /** Replaceable for tests; production deletes through the API client. */
  deleteAll?: typeof deleteAllMyData;
}

/** What useDeleteAllData returns; DeleteAllDataDialog renders the dialog from it. */
export type DeleteAllDataState = ReturnType<typeof useDeleteAllData>;

/**
 * The success toast. The count is shown only when it covers the whole run: after an earlier
 * attempt failed part-way, the server's count is only what the last attempt deleted.
 */
export function deletedMessage(count: number | null, wholeRun: boolean): string {
  if (count === null || !wholeRun) return 'Deleted all your recipes';
  return `Deleted ${count} recipe${count === 1 ? '' : 's'}`;
}

/** The delete-all-my-recipes dialog: whether it is open, the request, and its error. */
export function useDeleteAllData({
  storageMode,
  captureSession,
  notify,
  setRecipes,
  setSelectedRecipe,
  versions,
  reloadRecipes,
  writesInFlight,
  listLoading = false,
  onDeleted,
  deleteAll = deleteAllMyData,
}: UseDeleteAllDataOptions) {
  const [showDeleteAll, setShowDeleteAll] = useState(false);
  const [deleteAllError, setDeleteAllError] = useState<string | null>(null);
  // One request at a time, refused at once (a disabled button reaches the DOM only after a
  // render), as in useRestoreSamples.
  const runs = useSessionRuns(captureSession);
  // The session a delete failed in, forgotten when one succeeds: the server may have deleted some
  // recipes before it failed, so the next success's count is not the whole run. It says nothing
  // about a later session, whose own count is whole.
  const failedIn = useRef<(() => boolean) | null>(null);
  // Which opening of the dialog is on screen. The end of a session closes it (App.tsx), so a
  // failure that arrives later is not shown in the dialog the next person opens.
  const opening = useRef(0);

  const openDeleteAll = useCallback(() => {
    opening.current += 1;
    setDeleteAllError(null);
    setShowDeleteAll(true);
  }, []);

  const closeDeleteAll = useCallback(() => {
    opening.current += 1;
    setShowDeleteAll(false);
    setDeleteAllError(null);
  }, []);

  // Runs from a click, so it is the UI boundary: every error is logged with reportError and
  // shown in the dialog, which stays open so the user can retry. The typed confirmation is
  // checked here too, not only by the disabled button, so no other caller can skip it.
  //
  // A create, duplicate, import or samples restore still in flight could land on the server after
  // the delete and bring its recipe back, so the delete is not sent while the app is still
  // waiting on any such write (writesInFlight): the button is disabled with a note, and this
  // returns early as well, so no other caller can skip the wait. The write is waited for, never
  // aborted: an aborted fetch can still land on the server. This narrows the race but cannot close
  // it: a write the app gave up on (a timeout, a 409 "still saving", or one whose session ended
  // before the same user signed in again) is no longer waited for and can still land after the
  // delete; its recipe then shows up on the next load. Favorite and
  // rating changes are not waited for: they only change a recipe, and one that is gone gets a
  // 404, which removes it from the list and says it was deleted elsewhere.
  const handleDeleteAll = async (typed: string) => {
    if (typed !== DELETE_ALL_CONFIRMATION || writesInFlight || listLoading) return;
    const run = runs.begin('delete-all');
    if (!run) return;
    const shownIn = opening.current;
    try {
      setDeleteAllError(null);
      const { deletedCount } = await deleteAll(storageMode);
      if (!run.isCurrent()) return;
      onDeleted?.();
      versions.clear();
      setRecipes([]);
      setSelectedRecipe(null);
      setShowDeleteAll(false);
      notify(deletedMessage(deletedCount, !failedIn.current?.()));
      failedIn.current = null;
    } catch (err) {
      reportError('Delete all recipes', err);
      if (shownIn === opening.current) setDeleteAllError(errorMessage(err, 'Could not delete your recipes'));
      // After a session change the next message and the list are someone else's, or no one's.
      if (!run.isCurrent()) return;
      failedIn.current = run.isCurrent;
      // The server deletes one recipe at a time and may have stopped part-way (a 429 or a
      // timeout), so the list may still show recipes that are gone. Reload it.
      reloadRecipes();
    } finally {
      runs.end(run);
    }
  };

  return {
    showDeleteAll,
    deletingAll: runs.active.has('delete-all'),
    deleteAllError,
    waitingForWrites: writesInFlight,
    waitingForLoad: listLoading,
    openDeleteAll,
    closeDeleteAll,
    handleDeleteAll,
  };
}
