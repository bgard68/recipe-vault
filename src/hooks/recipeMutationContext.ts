import type { Dispatch, SetStateAction } from 'react';
import { deletePhoto, getPhoto, putPhoto } from '../api/photosApi';
import {
  createRecipe,
  deleteRecipe,
  getRecipe,
  restoreDeletedRecipe,
  updateRecipe,
  type VersionedRecipe,
} from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import type { Recipe, StorageMode } from '../types/recipe';
import { isAlreadyGone } from '../utils/errors';

/** The API calls the recipe mutation hooks make. Replaceable so the hooks can be tested. */
export interface RecipeMutationsApi {
  createRecipe: typeof createRecipe;
  updateRecipe: typeof updateRecipe;
  deleteRecipe: typeof deleteRecipe;
  restoreDeletedRecipe: typeof restoreDeletedRecipe;
  getRecipe: typeof getRecipe;
  putPhoto: typeof putPhoto;
  getPhoto: typeof getPhoto;
  deletePhoto: typeof deletePhoto;
}

export const DEFAULT_RECIPE_API: RecipeMutationsApi = {
  createRecipe,
  updateRecipe,
  deleteRecipe,
  restoreDeletedRecipe,
  getRecipe,
  putPhoto,
  getPhoto,
  deletePhoto,
};

/** What every recipe mutation hook needs from the app. */
export interface RecipeMutationContext {
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  setSelectedRecipe: Dispatch<SetStateAction<Recipe | null>>;
  /** Each recipe's version, sent back in If-Match and updated from every response. */
  versions: RecipeVersions;
  /** Defaults to DEFAULT_RECIPE_API. */
  api?: RecipeMutationsApi;
}

/** Shown when a quick change (favorite, rating) hit a newer version, which is now shown. */
export const CHANGED_ELSEWHERE_MESSAGE =
  'This recipe was changed elsewhere. The latest version is shown now. Check it, then try again.';

/** The same where the user has nothing to try again: after a refresh, or a delete they decided against. */
export const LATEST_SHOWN_MESSAGE = 'This recipe was changed elsewhere. The latest version is shown now.';

/** Shown when a recipe being changed turns out to have been deleted elsewhere. */
export const DELETED_ELSEWHERE_MESSAGE = 'This recipe was deleted elsewhere.';

/**
 * Puts a recipe as just read or saved into the list, records its version, and refreshes the
 * detail dialog only if it still shows that recipe (it may have been closed or another opened
 * while the request was in flight).
 */
export function showLatest(ctx: RecipeMutationContext, { recipe, etag }: VersionedRecipe): void {
  ctx.versions.set(recipe.id, etag);
  ctx.setRecipes((prev) => prev.map((r) => (r.id === recipe.id ? recipe : r)));
  ctx.setSelectedRecipe((cur) => (cur?.id === recipe.id ? recipe : cur));
}

/**
 * Runs a keyed create to its end and forgets its key, since the next one is a new action. Null
 * when the session changed meanwhile: the result is then nobody's to see.
 *
 * A 404 to a keyed create means an earlier try did save the recipe, and it was deleted since. The
 * user wants it saved now, so that is a new action: `create` runs once more, with a new key. Any
 * other error is not saved or not known to be, so it is rethrown and the key is kept.
 */
export async function finishKeyedCreate(
  create: () => Promise<VersionedRecipe>,
  forgetKey: () => void,
  isCurrent: () => boolean
): Promise<VersionedRecipe | null> {
  let created: VersionedRecipe;
  try {
    created = await create();
  } catch (err) {
    if (!isAlreadyGone(err)) throw err;
    forgetKey();
    if (!isCurrent()) return null;
    created = await create();
  }
  forgetKey();
  return isCurrent() ? created : null;
}

/** Takes a recipe out of the list, its version and the detail dialog. */
export function removeRecipe(ctx: RecipeMutationContext, id: string): void {
  ctx.versions.delete(id);
  ctx.setRecipes((prev) => prev.filter((r) => r.id !== id));
  ctx.setSelectedRecipe((cur) => (cur?.id === id ? null : cur));
}

/** A recipe being changed or deleted turned out deleted elsewhere: remove it and say so. */
export function removeDeletedElsewhere(ctx: RecipeMutationContext, id: string): void {
  removeRecipe(ctx, id);
  ctx.notify(DELETED_ELSEWHERE_MESSAGE);
}
