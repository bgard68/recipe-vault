import { useState } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { isAlreadyGone, isPreconditionFailed, reportError, requestErrorMessage } from '../utils/errors';
import { RecipeChanges } from '../utils/recipeChanges';
import { withSavedFirst } from '../utils/recipeList';
import { trackWrite } from '../utils/writesInFlight';
import type { DeletedRecipe, RestoreDeleted, TitledDeletedRecipe } from '../types/deletedRecipe';
import type { Recipe, RecipeInput } from '../types/recipe';
import {
  CHANGED_ELSEWHERE_MESSAGE,
  DEFAULT_RECIPE_API,
  LATEST_SHOWN_MESSAGE,
  removeDeletedElsewhere,
  removeRecipe,
  showLatest,
} from './recipeMutationContext';
import type { PhotoChange } from './recipePhotoSave';
import { useDuplicateRecipe, type DuplicateRecipeContext } from './useDuplicateRecipe';
import { useRecipeSave, type CloseForm } from './useRecipeSave';
import { useSessionRuns } from './useSessionRuns';

/** Asked before deleting a recipe that changed since it was loaded. */
export const DELETE_CHANGED_PROMPT = 'This recipe changed since you loaded it. Delete it anyway?';

interface UseRecipeMutationsOptions extends DuplicateRecipeContext {
  /** Asks the user a yes/no question; window.confirm by default, replaceable for tests. */
  confirm?: (message: string) => boolean;
  /**
   * Called after a recipe was deleted here and is off the screen, when it can be put back, and only in the
   * session the delete began in.
   */
  onDeleted?: (deleted: TitledDeletedRecipe) => void;
}

/**
 * Saving, favoriting, rating, duplicating and deleting a recipe. Each change updates the list
 * (and the open detail dialog) only if the session it started in is still current. Every PUT
 * and DELETE carries the recipe's known version in If-Match; see useRecipeSave for the form's
 * conflict handling, useDuplicateRecipe for the copy, and below for the quick changes and delete.
 */
export function useRecipeMutations(options: UseRecipeMutationsOptions) {
  const { storageMode, captureSession, notify, versions } = options;
  const api = options.api ?? DEFAULT_RECIPE_API;
  const confirm = options.confirm ?? ((message: string) => window.confirm(message));
  // Not React state: a refresh must see a change at once, not after a render.
  const [changes] = useState(() => new RecipeChanges());
  const save = useRecipeSave({ ...options, trackChange: (id, change) => changes.during(id, change) });
  const { duplicating, handleDuplicate, forgetDuplicates } = useDuplicateRecipe(options);
  // One set for favorite AND rating: both are PUTs of the same recipe with the same If-Match, so
  // a second one sent while the first is in flight would be refused (412) because of the user's
  // own first change, and reported as "changed elsewhere".
  //
  // Edit is disabled for the recipes in `active`: a form opened now would hold the recipe and
  // version the quick update is about to replace, and its save would be refused (412) because of
  // the user's own click.
  //
  // Kept per session, as the sample recipes have the same id in every account: one person's
  // unfinished change must not disable the next person's.
  const quickUpdates = useSessionRuns(captureSession);

  /**
   * After a 412, shows the recipe as stored now and says so: the quick change is not re-applied
   * on top of someone else's edit without the user seeing it. A 404 means it was deleted.
   */
  const reloadChanged = async (recipe: Recipe, isCurrent: () => boolean, message: string) => {
    try {
      const latest = await api.getRecipe(recipe.id, storageMode);
      if (!isCurrent()) return;
      showLatest(options, latest);
      notify(message);
    } catch (err) {
      if (isAlreadyGone(err)) {
        if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
        return;
      }
      reportError('Reload changed recipe', err);
      if (isCurrent()) notify(requestErrorMessage(err, 'This recipe was changed elsewhere and could not be reloaded.'));
    }
  };

  // These handlers run from click events, so a rejected promise would otherwise vanish as an
  // unhandled rejection and the user would never learn that the change was not saved. They are
  // the UI boundary, so they catch everything: nothing is swallowed, every error is logged with
  // reportError and its message shown in a toast. Once the session has changed it is only logged,
  // and no follow-up request is sent: both would reach the next person signed in.
  const quickUpdate = async (recipe: Recipe, patch: Partial<RecipeInput>, action: string, fallback: string) => {
    // One quick update per recipe at a time, favorite and rating together: each click sends a
    // value from the same snapshot, so a quick second click would repeat the first instead of
    // undoing it; two requests could finish in either order; and the second would carry the
    // version the first one replaces. Clicks during the request are ignored.
    const run = quickUpdates.begin(recipe.id);
    if (!run) return;
    const { isCurrent } = run;
    try {
      const saved = await api.updateRecipe(recipe.id, patch, recipe, storageMode, versions.get(recipe.id));
      if (!isCurrent()) return;
      showLatest(options, saved);
    } catch (err) {
      if (isPreconditionFailed(err) && isCurrent()) {
        await reloadChanged(recipe, isCurrent, CHANGED_ELSEWHERE_MESSAGE);
        return;
      }
      // A 404: deleted elsewhere, so there is nothing left to favorite or rate.
      if (isAlreadyGone(err)) {
        if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
        return;
      }
      reportError(action, err);
      if (isCurrent()) notify(requestErrorMessage(err, fallback));
    } finally {
      quickUpdates.end(run);
    }
  };

  const handleToggleFavorite = (recipe: Recipe) =>
    quickUpdate(recipe, { favorite: !recipe.favorite }, 'Update favorite', 'Could not update favorite');

  const handleRate = (recipe: Recipe, rating: number) =>
    quickUpdate(recipe, { rating }, 'Save rating', 'Could not save rating');

  /**
   * Deletes conditionally on the known version. On a 412 the user is asked whether to delete
   * the changed recipe anyway; yes deletes it at its current version, no shows that version.
   * Returns null when nothing was deleted, otherwise what can undo it, if anything.
   */
  const deleteConditionally = async (
    recipe: Recipe,
    isCurrent: () => boolean
  ): Promise<{ undo: DeletedRecipe | undefined } | null> => {
    try {
      return { undo: await api.deleteRecipe(recipe.id, storageMode, versions.get(recipe.id)) };
    } catch (err) {
      // After a session change the question, and the second DELETE, would be the next person's:
      // sample recipes have the same id in every account.
      if (!isPreconditionFailed(err) || !isCurrent()) throw err;
      if (!confirm(DELETE_CHANGED_PROMPT)) {
        await reloadChanged(recipe, isCurrent, LATEST_SHOWN_MESSAGE);
        return null;
      }
      // The 412 should carry the current version; if it did not, read it. A 404 then means it
      // was deleted elsewhere meanwhile: gone, as the user wanted, but not by this click.
      let etag = err.etag;
      if (!etag) {
        try {
          etag = (await api.getRecipe(recipe.id, storageMode)).etag;
        } catch (readErr) {
          if (!isAlreadyGone(readErr)) throw readErr;
          if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
          return null;
        }
        if (!isCurrent()) return null;
      }
      return { undo: await api.deleteRecipe(recipe.id, storageMode, etag ?? undefined) };
    }
  };

  const handleDelete = async (recipe: Recipe) => {
    const isCurrent = captureSession();
    try {
      const deleted = await deleteConditionally(recipe, isCurrent);
      if (!deleted || !isCurrent()) return;
      removeRecipe(options, recipe.id);
      notify('Recipe deleted');
      if (deleted.undo) options.onDeleted?.({ ...deleted.undo, title: recipe.title });
    } catch (err) {
      // A 404 from either DELETE: deleted elsewhere. Gone, as the user wanted, so no error, but
      // not by this click (deleteRecipe already counts a 404 on its own resend as success).
      if (isAlreadyGone(err)) {
        if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
        return;
      }
      reportError('Delete recipe', err);
      if (isCurrent()) notify(requestErrorMessage(err, 'Could not delete recipe'));
    }
  };

  /**
   * Counted as a write until it is answered, so that Delete My Data waits for it. A refresh leaves the old ID
   * alone meanwhile; one under a new ID is known to it by the version recorded here.
   */
  const handleRestore: RestoreDeleted = async (deleted) => {
    const isCurrent = captureSession();
    try {
      return await changes.during(deleted.recipeId, () =>
        trackWrite(getCurrentSession()?.userId, async () => {
          const back = await api.restoreDeletedRecipe(deleted, storageMode);
          if (!isCurrent()) return null;
          versions.set(back.recipe.id, back.etag);
          options.setRecipes((prev) => withSavedFirst(prev, [back.recipe]));
          return back;
        })
      );
    } catch (err) {
      if (isCurrent()) throw err;
      // The caller and its window are gone with the session, so nobody else would log it.
      reportError('Put a deleted recipe back', err);
      return null;
    }
  };

  /** After all recipes were deleted: saving the same content again is a new action. */
  const forgetSubmissions = () => {
    save.forgetSubmission();
    forgetDuplicates();
  };

  // Each change of an existing recipe, from the click to its end, is known to a refresh.
  const conflictId = save.conflict?.recipe.id;
  return {
    ...save,
    handleSave: (
      input: RecipeInput,
      editing: Recipe | null,
      closeForm: CloseForm,
      photo?: PhotoChange | null,
      onSaved?: (recipe: Recipe) => void
    ) => changes.during(editing?.id, () => save.handleSave(input, editing, closeForm, photo, onSaved)),
    keepMyChanges: () => changes.during(conflictId, save.keepMyChanges),
    loadTheirVersion: () => changes.during(conflictId, save.loadTheirVersion),
    duplicating,
    quickUpdatingIds: quickUpdates.active,
    /** What useRefreshRecipes must leave alone. */
    changes,
    forgetSubmissions,
    handleToggleFavorite: (recipe: Recipe) => changes.during(recipe.id, () => handleToggleFavorite(recipe)),
    handleRate: (recipe: Recipe, rating: number) => changes.during(recipe.id, () => handleRate(recipe, rating)),
    handleDuplicate,
    handleDelete: (recipe: Recipe) => changes.during(recipe.id, () => handleDelete(recipe)),
    handleRestore,
  };
}
