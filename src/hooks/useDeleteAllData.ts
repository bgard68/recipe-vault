import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { deleteAllMyData } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { errorMessage, reportError } from '../utils/errors';
import type { Recipe, StorageMode } from '../types/recipe';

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
  deleteAll = deleteAllMyData,
}: UseDeleteAllDataOptions) {
  const [showDeleteAll, setShowDeleteAll] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [deleteAllError, setDeleteAllError] = useState<string | null>(null);
  // One request at a time, set at once (a disabled button reaches the DOM only after a render),
  // as in useRestoreSamples.
  const inFlight = useRef(false);
  // Set when a delete fails, cleared when one succeeds: the server may have deleted some recipes
  // before it failed, so the next success's count is not the whole run.
  const earlierAttemptFailed = useRef(false);

  const openDeleteAll = useCallback(() => {
    setDeleteAllError(null);
    setShowDeleteAll(true);
  }, []);

  const closeDeleteAll = useCallback(() => {
    setShowDeleteAll(false);
    setDeleteAllError(null);
  }, []);

  // Runs from a click, so it is the UI boundary: every error is logged with reportError and
  // shown in the dialog, which stays open so the user can retry. The typed confirmation is
  // checked here too, not only by the disabled button, so no other caller can skip it.
  //
  // Not handled: a create, duplicate or import still in flight when the delete succeeds adds its
  // recipe to the emptied list when it resolves. The client cannot tell whether that write
  // landed before the server's delete (so the recipe is gone) or after it (so it exists), and
  // dropping it could hide a recipe that exists. Changing or deleting a recipe that is gone gets
  // a 404, which removes it from the list and says it was deleted elsewhere.
  const handleDeleteAll = async (typed: string) => {
    if (typed !== DELETE_ALL_CONFIRMATION || inFlight.current) return;
    inFlight.current = true;
    let isCurrent = () => false;
    try {
      isCurrent = captureSession();
      setDeletingAll(true);
      setDeleteAllError(null);
      const { deletedCount } = await deleteAll(storageMode);
      if (!isCurrent()) return;
      versions.clear();
      setRecipes([]);
      setSelectedRecipe(null);
      setShowDeleteAll(false);
      notify(deletedMessage(deletedCount, !earlierAttemptFailed.current));
      earlierAttemptFailed.current = false;
    } catch (err) {
      reportError('Delete all recipes', err);
      earlierAttemptFailed.current = true;
      setDeleteAllError(errorMessage(err, 'Could not delete your recipes'));
      // The server deletes one recipe at a time and may have stopped part-way (a 429 or a
      // timeout), so the list may still show recipes that are gone. Reload it, unless the
      // session changed meanwhile (then the list belongs to someone else, or no one).
      if (isCurrent()) reloadRecipes();
    } finally {
      inFlight.current = false;
      setDeletingAll(false);
    }
  };

  return { showDeleteAll, deletingAll, deleteAllError, openDeleteAll, closeDeleteAll, handleDeleteAll };
}
