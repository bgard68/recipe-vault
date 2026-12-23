import { useEffect, useRef } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { stableStringify } from '../api/idempotencyKey';
import type { Recipe, RecipeInput } from '../types/recipe';
import { errorMessage, isKeyedSaveStillRunning, reportError, STILL_SAVING_MESSAGE } from '../utils/errors';
import { withoutHttpLinks } from '../utils/format';
import { copySavedMessage, copyTitle, freeCopyMark } from '../utils/recipeCopy';
import { withSavedFirst } from '../utils/recipeList';
import { trackWrite } from '../utils/writesInFlight';
import { DEFAULT_RECIPE_API, finishKeyedCreate } from './recipeMutationContext';
import type { RecipeSaveContext } from './useRecipeSave';
import { useSessionRuns } from './useSessionRuns';
import { createSubmissionKeys } from './useSubmissionKeys';

export interface DuplicateRecipeContext extends RecipeSaveContext {
  /** The list, for a copy's title that is not in it yet. */
  recipes: readonly Recipe[];
  /** The recipe whose window is open. */
  selectedRecipe: Recipe | null;
  /** As for a new recipe, but told that this one is a copy: see useViewBehindWindow. */
  onCreated?: (recipe: Recipe, isCopy?: boolean) => boolean;
}

/** What is kept of one user's copies not known to be saved, so that trying again finishes them. */
interface UnfinishedCopies {
  /** Undefined when nobody is signed in. */
  userId: string | undefined;
  keys: ReturnType<typeof createSubmissionKeys>;
  /**
   * The mark of each copy, by what is copied. A reload may list that copy meanwhile: trying again
   * with the next number would then save a second one.
   */
  marks: Map<string, string>;
}

/**
 * Saves a copy of a recipe. The original's window stays open: when it changed to the copy, people
 * went on to edit the copy, thinking it was the recipe they had opened.
 */
export function useDuplicateRecipe(ctx: DuplicateRecipeContext) {
  const { storageMode, captureSession, notify, recipes, setRecipes, versions, selectedRecipe } = ctx;
  const api = ctx.api ?? DEFAULT_RECIPE_API;
  // The copies being saved, by the recipe copied: deleting all recipes waits for them.
  const runs = useSessionRuns(captureSession);
  const unfinished = useRef<UnfinishedCopies | null>(null);

  /**
   * The signed-in user's unfinished copies. They outlive the session: a user whose sign-in expired
   * can still finish a copy after signing in again. The sample recipes have the same id in every
   * account, so another user starts with none, in a new object, not an emptied one: a copy the last
   * user left running still changes only the object it started with.
   */
  const unfinishedCopies = (): UnfinishedCopies => {
    const userId = getCurrentSession()?.userId;
    if (!unfinished.current || unfinished.current.userId !== userId) {
      unfinished.current = { userId, keys: createSubmissionKeys(), marks: new Map() };
    }
    return unfinished.current;
  };

  // A copy is saved long after the render its click came from, so it needs what is open then.
  const openRecipe = useRef(selectedRecipe);
  useEffect(() => {
    openRecipe.current = selectedRecipe;
  });

  const duplicateRecipe = async (recipe: Recipe, isCurrent: () => boolean) => {
    // A copy is a new recipe, and the API refuses an http link on one: a link stored before the
    // https-only rule is left out instead of failing the whole copy, and the user is told.
    const { recipe: content, dropped } = withoutHttpLinks<RecipeInput>({
      title: recipe.title,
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
      // Every field, the optional ones too: a new one left out here does not compile.
    } satisfies Record<keyof RecipeInput, unknown>);
    const submission = stableStringify([recipe.id, content]);
    const { keys, marks } = unfinishedCopies();
    const mark = marks.get(submission) ?? freeCopyMark(recipe.title, recipes);
    marks.set(submission, mark);
    const input = { ...content, title: copyTitle(recipe.title, mark) };
    // Made only if the API is called, and kept until the copy is known to be saved: Duplicate
    // clicked again after a timeout finishes this copy instead of making a second one.
    const copy = await finishKeyedCreate(
      () =>
        trackWrite(getCurrentSession()?.userId, () =>
          api.createRecipe(input, storageMode, () => keys.keyFor(recipe.id, input))
        ),
      () => keys.forget(recipe.id, input),
      isCurrent
    );
    marks.delete(submission);
    if (!copy) return;
    versions.set(copy.recipe.id, copy.etag);
    setRecipes((prev) => withSavedFirst(prev, [copy.recipe]));
    notify(
      copySavedMessage({
        title: recipe.title,
        mark,
        droppedLinks: dropped,
        filtersCleared: ctx.onCreated?.(copy.recipe, true) ?? false,
        originalOpen: openRecipe.current?.id === recipe.id,
      })
    );
  };

  // Called from a click, so it catches everything: see quickUpdate in useRecipeMutations.
  const handleDuplicate = async (recipe: Recipe) => {
    // A second click while the copy is being saved would create a second copy.
    const run = runs.begin(recipe.id);
    if (!run) return;
    const { isCurrent } = run;
    try {
      await duplicateRecipe(recipe, isCurrent);
    } catch (err) {
      reportError('Duplicate recipe', err);
      if (!isCurrent()) return;
      // A 409 means the copy is still being saved, not that it failed.
      notify(isKeyedSaveStillRunning(err) ? STILL_SAVING_MESSAGE : errorMessage(err, 'Could not duplicate recipe'));
    } finally {
      runs.end(run);
    }
  };

  /** After all recipes were deleted: copying the same recipe again is a new action. */
  const forgetDuplicates = () => {
    unfinished.current = null;
  };

  return { duplicating: runs.active.size > 0, handleDuplicate, forgetDuplicates };
}
