import { useCallback, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { deleteAllMyData } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import {
  deletedMessage,
  waitReason,
  type DataPart,
  type DeleteWaits,
  type DocumentPart,
  type PartCounts,
} from '../utils/deleteParts';
import { reportError, requestErrorMessage } from '../utils/errors';
import { hasUnansweredWrite, subscribeToWrites } from '../utils/writesInFlight';
import type { MealPlan, ShoppingList } from '../types/kitchen';
import type { Recipe, StorageMode } from '../types/recipe';
import { useSessionRuns } from './useSessionRuns';
import { deleteWithDocuments, type OwnedDocument } from './useUserDocument';

/** What the user must type, exactly, before anything is deleted. */
export const DELETE_ALL_CONFIRMATION = 'DELETE';

const DOCUMENT_PARTS: readonly DocumentPart[] = ['mealPlan', 'shoppingList'];

/** Both documents as useMealPlan and useShoppingList give them. */
export interface DeletableDocuments {
  mealPlan: OwnedDocument<MealPlan>;
  shoppingList: OwnedDocument<ShoppingList>;
}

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
   * with "keep mine", a duplicate, an import or a samples restore). A delete waits for it when the
   * recipes are chosen, and only then.
   */
  writesInFlight: boolean;
  /**
   * True while the recipe list is loading. A delete of the recipes waits for that too: a load that
   * read them before the delete would show them again after it.
   */
  listLoading?: boolean;
  /** How many recipes the list holds; null while it is loading or could not be loaded. */
  recipeCount?: number | null;
  /** The user's meal plan and shopping list. Without them, neither can be deleted here. */
  documents?: DeletableDocuments;
  /**
   * Called once every recipe is gone (never when only other parts were chosen), before the success
   * message: the app drops a list load that started meanwhile, and the idempotency keys of saves it
   * may have repeated.
   */
  onDeleted?: () => void;
  /** Replaceable for tests; production deletes through the API client. */
  deleteAll?: typeof deleteAllMyData;
}

/** What useDeleteAllData returns; DeleteAllDataDialog renders the dialog from it. */
export type DeleteAllDataState = ReturnType<typeof useDeleteAllData>;

export { deletedMessage };

/** The documents among the chosen parts. Throws when the app did not provide one of them. */
function chosenDocuments(documents: DeletableDocuments | undefined, parts: readonly DataPart[]) {
  return DOCUMENT_PARTS.filter((part) => parts.includes(part)).map((part) => {
    // Deleted without its document, it would stay on screen, and a waiting save could bring it back.
    if (!documents) throw new Error('This cannot be deleted right now. Reload the page and try again.');
    return documents[part];
  });
}

function partCounts(recipes: number | null, documents: DeletableDocuments | undefined): PartCounts {
  const counts: PartCounts = {};
  if (recipes !== null) counts.recipes = recipes;
  if (documents?.mealPlan.status === 'ready') counts.mealPlan = documents.mealPlan.value.entries.length;
  if (documents?.shoppingList.status === 'ready') counts.shoppingList = documents.shoppingList.value.items.length;
  return counts;
}

/** The delete-my-data dialog: whether it is open, the request, and its error. */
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
  recipeCount = null,
  documents,
  onDeleted,
  deleteAll = deleteAllMyData,
}: UseDeleteAllDataOptions) {
  // The app's flags cover this session; the count also covers one the same user signed out of.
  const unanswered = useSyncExternalStore(subscribeToWrites, () => hasUnansweredWrite(getCurrentSession()?.userId));
  const waitingForWrites = writesInFlight || unanswered;
  const waits: DeleteWaits = {
    waitingForWrites,
    waitingForLoad: listLoading,
    // Not a save that failed: it may never succeed, and must not keep its data from being deleted.
    savingDocuments: DOCUMENT_PARTS.filter((p) => documents?.[p].saving && documents[p].problem === null),
  };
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

  const openDeleteAll = () => {
    opening.current += 1;
    setDeleteAllError(null);
    setShowDeleteAll(true);
    // A document is read only when its view opens, and the dialog shows how much each one holds.
    for (const part of DOCUMENT_PARTS) {
      if (documents?.[part].status !== 'ready') documents?.[part].reload();
    }
  };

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
  // aborted: an aborted fetch can still land on the server. A write whose session ended before
  // the same user signed in again is waited for too (trackWrite); an import is aborted then, so it
  // is waited for as long as an attempt may take (trackAbortableWrite). This narrows the race but
  // cannot close it: a write the app gave up on (a timeout, a 409 "still saving") is not waited
  // for, nor is an aborted import the server takes longer over, and either can still land after
  // the delete; the recipe then shows up on the next load. Favorite and
  // rating changes are not waited for: they only change a recipe, and one that is gone gets a
  // 404, which removes it from the list and says it was deleted elsewhere.
  //
  // All of that concerns the recipes, and only when they are chosen. A chosen meal plan or shopping
  // list sends no saves while the delete runs, and is emptied or read again after it, by
  // deleteWithDocuments. An empty choice is refused: nothing is ever deleted that was not chosen.
  const handleDeleteAll = async (typed: string, parts: readonly DataPart[] = []) => {
    if (typed !== DELETE_ALL_CONFIRMATION || parts.length === 0 || waitReason(parts, waits) !== null) return;
    const run = runs.begin('delete-all');
    if (!run) return;
    const shownIn = opening.current;
    const recipesChosen = parts.includes('recipes');
    try {
      setDeleteAllError(null);
      const { deletedCount } = await deleteWithDocuments(chosenDocuments(documents, parts), () =>
        deleteAll(storageMode, parts)
      );
      if (!run.isCurrent()) return;
      if (recipesChosen) {
        onDeleted?.();
        versions.clear();
        setRecipes([]);
        setSelectedRecipe(null);
      }
      setShowDeleteAll(false);
      notify(deletedMessage(deletedCount, !failedIn.current?.(), parts));
      if (recipesChosen) failedIn.current = null;
    } catch (err) {
      reportError('Delete data', err);
      if (shownIn === opening.current) setDeleteAllError(requestErrorMessage(err, 'Could not delete what you chose'));
      // After a session change the next message and the list are someone else's, or no one's.
      if (!run.isCurrent() || !recipesChosen) return;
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
    ...waits,
    counts: partCounts(recipeCount, documents),
    openDeleteAll,
    closeDeleteAll,
    handleDeleteAll,
  };
}
