import { useState, type RefObject } from 'react';
import { forgetLocalUndo } from '../api/deletedLocal';
import type { RestoreDeleted, TitledDeletedRecipe } from '../types/deletedRecipe';
import type { Recipe, StorageMode } from '../types/recipe';
import { deleteNote } from '../utils/deletedMessages';
import { RECIPE_DELETED, undoOffer } from '../utils/undoOffer';
import { useActionBar } from './useActionBar';
import type { RefreshOutcome } from './useRecipes';

interface UseDeletedRecipesOptions {
  storageMode: StorageMode;
  recipes: readonly Recipe[];
  /** useRecipes' refreshRecipes: finds what another tab or device has put back, and says nothing. */
  refreshRecipes: () => Promise<RefreshOutcome>;
  toast: string | null;
  notify: (message: string) => void;
  mainRef: RefObject<HTMLElement | null>;
}

/**
 * The way back for a deleted recipe: what the question before a delete says of it, Undo in the bar right
 * after, and with an account the window Recently deleted. The demo and the local preview have only Undo.
 */
export function useDeletedRecipes(options: UseDeletedRecipesOptions) {
  const { storageMode, recipes, toast, notify, mainRef } = options;
  const canOnlyUndo = storageMode === 'browser-local';
  const bar = useActionBar({ toast, notify, returnFocusTo: mainRef });
  const [windowOpen, setWindowOpen] = useState(false);
  const refreshRecipes = () => void options.refreshRecipes();

  /** For useRecipeMutations' `onDeleted`; `restore` is its `handleRestore`. */
  const offerUndo = (deleted: TitledDeletedRecipe, restore: RestoreDeleted) =>
    bar.show(
      undoOffer(deleted, {
        canOnlyUndo,
        // In the list as it was when the delete was pressed.
        hadPhoto: recipes.some(({ id, photo }) => id === deleted.recipeId && photo),
        restore,
        refreshRecipes,
        notify,
      })
    );

  /**
   * For useRecipeMutations' `notify`. The bar is always about the last delete, also when the answer to that one
   * named nothing to undo: `onDeleted`, which would put a new offer in the bar, is then not called.
   */
  const notifyOfMutation = (message: string) => {
    if (message === RECIPE_DELETED) bar.withdraw();
    notify(message);
  };

  return {
    bar,
    offerUndo,
    notifyOfMutation,
    deleteNote: deleteNote(canOnlyUndo),
    windowOpen,
    openWindow: canOnlyUndo ? undefined : () => setWindowOpen(true),
    closeWindow: () => setWindowOpen(false),
    refreshRecipes,
    /** For the end of a session: nothing of it may reach the next person. */
    reset: () => {
      bar.clear();
      setWindowOpen(false);
      forgetLocalUndo();
    },
  };
}
