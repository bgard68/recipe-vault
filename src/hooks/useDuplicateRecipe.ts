import { useEffect, useRef } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { stableStringify } from '../api/idempotencyKey';
import type { VersionedRecipe } from '../api/recipesApi';
import type { Recipe, RecipeInput } from '../types/recipe';
import { isKeyedSaveStillRunning, reportError, requestErrorMessage, STILL_SAVING_MESSAGE } from '../utils/errors';
import { withoutHttpLinks } from '../utils/format';
import { copySavedMessage, copyTitle, freeCopyMark } from '../utils/recipeCopy';
import { withSavedFirst } from '../utils/recipeList';
import { trackWrite } from '../utils/writesInFlight';
import { DEFAULT_RECIPE_API, finishKeyedCreate, showLatest } from './recipeMutationContext';
import { copyPhoto, isNoRoom, type CopiedPhoto } from './recipePhotoSave';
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
  /** The copies that are saved without the original's own picture, by what is copied. */
  withoutPhoto: Map<string, { copy: VersionedRecipe; title: string }>;
}

const PHOTO_NOT_COPIED = 'Its photo could not be copied. Duplicate the recipe again to try only the photo.';
const PHOTO_NOT_FOUND = 'Its photo could not be copied, because it was not found.';
const NO_ROOM_FOR_PHOTO = "Its photo was not copied, because there's no room for another photo.";
const PHOTO_REFUSED = 'Its photo was not copied, because the recipe service did not accept it.';

/** Why the copy has no picture, for the user. */
function photoProblemOf(photo: Exclude<CopiedPhoto, { outcome: 'copied' }>): string {
  if (photo.outcome === 'picture-gone') return PHOTO_NOT_FOUND;
  if (photo.outcome === 'refused') return isNoRoom(photo.error) ? NO_ROOM_FOR_PHOTO : PHOTO_REFUSED;
  return PHOTO_NOT_COPIED;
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
      unfinished.current = { userId, keys: createSubmissionKeys(), marks: new Map(), withoutPhoto: new Map() };
    }
    return unfinished.current;
  };

  // A copy is saved long after the render its click came from, so it needs what is open then.
  const openRecipe = useRef(selectedRecipe);
  useEffect(() => {
    openRecipe.current = selectedRecipe;
  });

  /**
   * Tries again to give an earlier copy its picture. False when that copy was deleted meanwhile, so that
   * the user gets a new one.
   */
  const finishPhoto = async (recipe: Recipe, submission: string, isCurrent: () => boolean): Promise<boolean> => {
    const { withoutPhoto } = unfinishedCopies();
    const earlier = withoutPhoto.get(submission);
    if (!earlier) return false;
    // The user gave it another picture meanwhile, which must not be replaced.
    if (recipes.find((r) => r.id === earlier.copy.recipe.id)?.photo) {
      withoutPhoto.delete(submission);
      return false;
    }
    const photo = await copyPhoto(api, recipe, earlier.copy.recipe.id, { storageMode, isCurrent });
    if (photo.outcome === 'copied') {
      withoutPhoto.delete(submission);
      if (!isCurrent()) return true;
      showLatest(ctx, photo.copy);
      notify(`The photo was added to "${earlier.title}".`);
      return true;
    }
    reportError('Copy the photo of a recipe', photo.error);
    if (photo.outcome !== 'failed') withoutPhoto.delete(submission);
    if (photo.outcome === 'copy-gone') return false;
    if (!isCurrent()) return true;
    if (photo.outcome === 'failed') {
      if (photo.latest) showLatest(ctx, photo.latest);
      // As for a new copy below.
      else if (photo.unclear) versions.delete(earlier.copy.recipe.id);
    }
    notify(photoProblemOf(photo));
    return true;
  };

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
    if (recipe.photo && (await finishPhoto(recipe, submission, isCurrent))) return;
    if (!isCurrent()) return;
    const { keys, marks, withoutPhoto } = unfinishedCopies();
    const mark = marks.get(submission) ?? freeCopyMark(recipe.title, recipes);
    marks.set(submission, mark);
    const input = { ...content, title: copyTitle(recipe.title, mark) };
    // Made only if the API is called, and kept until the copy is known to be saved: Duplicate
    // clicked again after a timeout finishes this copy instead of making a second one.
    let copy = await finishKeyedCreate(
      () =>
        trackWrite(getCurrentSession()?.userId, () =>
          api.createRecipe(input, storageMode, () => keys.keyFor(recipe.id, input))
        ),
      () => keys.forget(recipe.id, input),
      isCurrent
    );
    marks.delete(submission);
    if (!copy) return;
    // The copy is listed only when its picture is done. Its version changes with the picture, so a change
    // the user made to it before that would be refused, as if somebody else had changed it.
    let photoProblem = '';
    if (recipe.photo) {
      const photo = await copyPhoto(api, recipe, copy.recipe.id, { storageMode, isCurrent });
      if (photo.outcome === 'copied') copy = photo.copy;
      else {
        reportError('Copy the photo of a recipe', photo.error);
        photoProblem = photoProblemOf(photo);
        if (photo.outcome === 'failed') {
          if (photo.latest) copy = photo.latest;
          // The picture may be there all the same, and then the copy has a newer version: with the old one
          // the next change to it would be refused as if somebody else had changed it.
          else if (photo.unclear) copy = { ...copy, etag: null };
          withoutPhoto.set(submission, { copy, title: input.title });
        }
      }
    }
    if (!isCurrent()) return;
    const saved = copy;
    versions.set(saved.recipe.id, saved.etag);
    setRecipes((prev) => withSavedFirst(prev, [saved.recipe]));
    const message = copySavedMessage({
      title: recipe.title,
      mark,
      droppedLinks: dropped,
      filtersCleared: ctx.onCreated?.(saved.recipe, true) ?? false,
      originalOpen: openRecipe.current?.id === recipe.id,
    });
    notify(photoProblem ? `${message} ${photoProblem}` : message);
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
      notify(isKeyedSaveStillRunning(err) ? STILL_SAVING_MESSAGE : requestErrorMessage(err, 'Could not duplicate recipe'));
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
