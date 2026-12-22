import { useRef, useState } from 'react';
import {
  errorMessage,
  isAlreadyGone,
  isKeyedSaveStillRunning,
  isPreconditionFailed,
  reportError,
  STILL_SAVING_MESSAGE,
} from '../utils/errors';
import type { Recipe, RecipeInput } from '../types/recipe';
import { droppedLinksNote, withoutHttpLinks } from '../utils/format';
import { withSavedFirst } from '../utils/recipeList';
import {
  CHANGED_ELSEWHERE_MESSAGE,
  DEFAULT_RECIPE_API,
  finishKeyedCreate,
  removeDeletedElsewhere,
  removeRecipe,
  showLatest,
  type RecipeMutationContext,
} from './recipeMutationContext';
import { useRecipeSave } from './useRecipeSave';
import { useSubmissionKeys } from './useSubmissionKeys';

/** Asked before deleting a recipe that changed since it was loaded. */
export const DELETE_CHANGED_PROMPT = 'This recipe changed since you loaded it. Delete it anyway?';

interface UseRecipeMutationsOptions extends RecipeMutationContext {
  /** Asks the user a yes/no question; window.confirm by default, replaceable for tests. */
  confirm?: (message: string) => boolean;
}

/**
 * Saving, favoriting, rating, duplicating and deleting a recipe. Each change updates the list
 * (and the open detail dialog) only if the session it started in is still current. Every PUT
 * and DELETE carries the recipe's known version in If-Match; see useRecipeSave for the form's
 * conflict handling and below for the quick changes and delete.
 */
export function useRecipeMutations(options: UseRecipeMutationsOptions) {
  const { storageMode, captureSession, notify, setRecipes, setSelectedRecipe, versions } = options;
  const api = options.api ?? DEFAULT_RECIPE_API;
  const confirm = options.confirm ?? ((message: string) => window.confirm(message));
  const save = useRecipeSave(options);
  // One set for favorite AND rating: both are PUTs of the same recipe with the same If-Match, so
  // a second one sent while the first is in flight would be refused (412) because of the user's
  // own first change, and reported as "changed elsewhere".
  const quickUpdatesInFlight = useRef(new Set<string>());
  // The same ids as state, so a render sees them: Edit is disabled for these recipes. A form
  // opened now would hold the recipe and version the quick update is about to replace, and its
  // save would be refused (412) because of the user's own click.
  const [quickUpdatingIds, setQuickUpdatingIds] = useState<ReadonlySet<string>>(new Set());
  const duplicatesInFlight = useRef(new Set<string>());
  const duplicateKeys = useSubmissionKeys();
  // How many copies are being saved, as state so a render sees it: "Delete all my recipes"
  // waits for them (useDeleteAllData), and the ref above changes without re-rendering.
  const [duplicatingCount, setDuplicatingCount] = useState(0);

  /**
   * After a 412, shows the recipe as stored now and says so: the quick change is not re-applied
   * on top of someone else's edit without the user seeing it. A 404 means it was deleted.
   */
  const reloadChanged = async (recipe: Recipe, isCurrent: () => boolean) => {
    try {
      const latest = await api.getRecipe(recipe.id, storageMode);
      if (!isCurrent()) return;
      showLatest(options, latest);
      notify(CHANGED_ELSEWHERE_MESSAGE);
    } catch (err) {
      if (isAlreadyGone(err)) {
        if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
        return;
      }
      reportError('Reload changed recipe', err);
      if (isCurrent()) notify(errorMessage(err, 'This recipe was changed elsewhere and could not be reloaded.'));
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
    const inFlight = quickUpdatesInFlight.current;
    if (inFlight.has(recipe.id)) return;
    inFlight.add(recipe.id);
    setQuickUpdatingIds(new Set(inFlight));
    const isCurrent = captureSession();
    try {
      const saved = await api.updateRecipe(recipe.id, patch, recipe, storageMode, versions.get(recipe.id));
      if (!isCurrent()) return;
      showLatest(options, saved);
    } catch (err) {
      if (isPreconditionFailed(err) && isCurrent()) {
        await reloadChanged(recipe, isCurrent);
        return;
      }
      // A 404: deleted elsewhere, so there is nothing left to favorite or rate.
      if (isAlreadyGone(err)) {
        if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
        return;
      }
      reportError(action, err);
      if (isCurrent()) notify(errorMessage(err, fallback));
    } finally {
      inFlight.delete(recipe.id);
      setQuickUpdatingIds(new Set(inFlight));
    }
  };

  const handleToggleFavorite = (recipe: Recipe) =>
    quickUpdate(recipe, { favorite: !recipe.favorite }, 'Update favorite', 'Could not update favorite');

  const handleRate = (recipe: Recipe, rating: number) =>
    quickUpdate(recipe, { rating }, 'Save rating', 'Could not save rating');

  const handleDuplicate = async (recipe: Recipe) => {
    // A second click while the copy is being saved would create a second copy.
    if (duplicatesInFlight.current.has(recipe.id)) return;
    duplicatesInFlight.current.add(recipe.id);
    setDuplicatingCount((n) => n + 1);
    const isCurrent = captureSession();
    try {
      await duplicateRecipe(recipe, isCurrent);
    } catch (err) {
      reportError('Duplicate recipe', err);
      if (!isCurrent()) return;
      // A 409 means the copy is still being saved, not that it failed.
      notify(isKeyedSaveStillRunning(err) ? STILL_SAVING_MESSAGE : errorMessage(err, 'Could not duplicate recipe'));
    } finally {
      duplicatesInFlight.current.delete(recipe.id);
      setDuplicatingCount((n) => n - 1);
    }
  };

  const duplicateRecipe = async (recipe: Recipe, isCurrent: () => boolean) => {
    // A copy is a new recipe, and the API refuses an http link on one: a link stored before the
    // https-only rule is left out instead of failing the whole copy, and the user is told.
    const { recipe: input, dropped } = withoutHttpLinks<RecipeInput>({
      title: `${recipe.title} (Copy)`,
      description: recipe.description,
      category: recipe.category,
      difficulty: recipe.difficulty,
      prepTime: recipe.prepTime,
      cookTime: recipe.cookTime,
      servings: recipe.servings,
      rating: recipe.rating,
      favorite: false,
      tags: [...recipe.tags],
      ingredients: recipe.ingredients.map((i) => ({ ...i })),
      steps: [...recipe.steps],
      notes: recipe.notes,
      imageUrl: recipe.imageUrl,
      sourceUrl: recipe.sourceUrl,
    });
    // Made only if the API is called, and kept until the copy is known to be saved: Duplicate
    // clicked again after a timeout finishes this copy instead of making a second one.
    const copy = await finishKeyedCreate(
      () => api.createRecipe(input, storageMode, () => duplicateKeys.keyFor(recipe.id, input)),
      () => duplicateKeys.forget(recipe.id, input),
      isCurrent
    );
    if (!copy) return;
    versions.set(copy.recipe.id, copy.etag);
    setRecipes((prev) => withSavedFirst(prev, [copy.recipe]));
    // Show the copy only in place of the original: the user may have closed it, opened another
    // recipe or the form while the copy was being saved, and that must not be covered.
    setSelectedRecipe((cur) => (cur?.id === recipe.id ? copy.recipe : cur));
    notify(`Recipe duplicated${droppedLinksNote(dropped)}`);
  };

  /**
   * Deletes conditionally on the known version. On a 412 the user is asked whether to delete
   * the changed recipe anyway; yes deletes it at its current version, no shows that version.
   * Returns false when nothing was deleted.
   */
  const deleteConditionally = async (recipe: Recipe, isCurrent: () => boolean): Promise<boolean> => {
    try {
      await api.deleteRecipe(recipe.id, storageMode, versions.get(recipe.id));
      return true;
    } catch (err) {
      // After a session change the question, and the second DELETE, would be the next person's:
      // sample recipes have the same id in every account.
      if (!isPreconditionFailed(err) || !isCurrent()) throw err;
      if (!confirm(DELETE_CHANGED_PROMPT)) {
        await reloadChanged(recipe, isCurrent);
        return false;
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
          return false;
        }
        if (!isCurrent()) return false;
      }
      await api.deleteRecipe(recipe.id, storageMode, etag ?? undefined);
      return true;
    }
  };

  const handleDelete = async (recipe: Recipe) => {
    const isCurrent = captureSession();
    try {
      if (!(await deleteConditionally(recipe, isCurrent))) return;
      if (!isCurrent()) return;
      removeRecipe(options, recipe.id);
      notify('Recipe deleted');
    } catch (err) {
      // A 404 from either DELETE: deleted elsewhere. Gone, as the user wanted, so no error, but
      // not by this click (deleteRecipe already counts a 404 on its own resend as success).
      if (isAlreadyGone(err)) {
        if (isCurrent()) removeDeletedElsewhere(options, recipe.id);
        return;
      }
      reportError('Delete recipe', err);
      if (isCurrent()) notify(errorMessage(err, 'Could not delete recipe'));
    }
  };

  /** After "delete all my recipes": saving the same content again is a new action. */
  const forgetSubmissions = () => {
    save.forgetSubmission();
    duplicateKeys.reset();
  };

  return {
    ...save,
    duplicating: duplicatingCount > 0,
    quickUpdatingIds,
    forgetSubmissions,
    handleToggleFavorite,
    handleRate,
    handleDuplicate,
    handleDelete,
  };
}
