// The recipe API the hooks call. Each operation goes to the API over HTTP (recipesHttp.ts) or,
// in browser-preview mode, to this browser's localStorage (recipesLocal.ts); this module only
// picks one by storage mode, so the hooks see one interface either way.
import type { DeletedRecipe, RestoredRecipe } from '../types/deletedRecipe';
import type { Recipe, RecipeInput, StorageMode } from '../types/recipe';
import type { DataPart } from '../utils/deleteParts';
import type { DeleteAllResult, LoadResult, VersionedRecipe, VersionedRecipes } from './recipeResults';
import {
  httpCreateRecipe,
  httpDeleteAllMyData,
  httpDeleteRecipe,
  httpGetRecipe,
  httpImportRecipes,
  httpLoadRecipes,
  httpRestoreSampleRecipes,
  httpUpdateRecipe,
} from './recipesHttp';
import { deleteLocalForUndo, forgetLocalUndo, undoLocalDelete } from './deletedLocal';
import { httpRestoreDeletedRecipe } from './deletedRecipesApi';
import { clearOutLocalPhotos } from './photosLocal';
import { getCurrentSession } from './authSessionStore';
import { dropKeptPhotos, forgetKeptPhotos, keepOnlyPhotosOf, removeLocalPhotos } from './photoStore';
import {
  currentLocalUserId,
  localCreateRecipe,
  localDeleteAllMyData,
  localGetRecipe,
  localImportRecipes,
  localLoadRecipes,
  localRestoreSampleRecipes,
  localUpdateRecipe,
} from './recipesLocal';
import { sampleIdForms, type SampleRestoreMode, type SampleRestoreResult } from './sampleRestore';

export type { DeleteAllResult, LoadResult, VersionedRecipe, VersionedRecipes };
export { replaceApiDependenciesForTests } from './recipesHttp';

// Every function here is async, the browser-local branch included, so a localStorage failure
// (full or blocked storage) reaches the caller as a rejection like any API failure.

/**
 * The signed-in user's whole recipe list. The signal aborts the request in flight and any wait
 * between retries, and the abort reason is thrown; browser-preview mode reads synchronously.
 */
export async function loadRecipes(mode: StorageMode, signal?: AbortSignal): Promise<LoadResult> {
  if (mode === 'browser-local') {
    return { recipes: localLoadRecipes(), storage: 'browser-local', etags: new Map() };
  }
  const userId = getCurrentSession()?.userId;
  const loaded = await httpLoadRecipes(signal);
  // Pictures replaced or removed on another device, or whose recipe was, leave this one.
  if (userId !== undefined) await keepOnlyPhotosOf(userId, loaded.recipes);
  return loaded;
}

/** Removes this device's copies of the pictures of recipes that were deleted or reset in the account. */
async function dropPhotosOf(recipeIds: readonly string[]): Promise<void> {
  const userId = getCurrentSession()?.userId;
  // Signed out meanwhile: the sign-out has removed them all.
  if (userId !== undefined) await dropKeptPhotos({ userId, recipeIds });
}

/**
 * The recipe as stored now, with its version. Used to reload a recipe after a conflict. In
 * browser-preview mode a missing recipe throws a 404 ApiError, as the API would.
 */
export async function getRecipe(id: string, mode: StorageMode): Promise<VersionedRecipe> {
  return mode === 'browser-local' ? localGetRecipe(id) : await httpGetRecipe(id);
}

/**
 * Saves a new recipe. getIdempotencyKey returns the key that identifies the user action (see
 * idempotencyKey.ts): the same key only when repeating that same action. It is called only when
 * a request is sent; browser-preview mode sends none and makes no key.
 */
export async function createRecipe(
  input: RecipeInput,
  mode: StorageMode,
  getIdempotencyKey: () => string
): Promise<VersionedRecipe> {
  return mode === 'browser-local' ? localCreateRecipe(input) : await httpCreateRecipe(input, getIdempotencyKey());
}

/**
 * Saves changes to a recipe. ifMatch is the version the changes were made against; when given,
 * the API refuses the save with a 412 ApiError (carrying the current version) if the recipe has
 * changed since. A 412 caused only by our own retried attempt having been saved is not a
 * conflict and returns the stored recipe (see retriedConflict.ts).
 */
export async function updateRecipe(
  id: string,
  input: Partial<RecipeInput>,
  current: Recipe,
  mode: StorageMode,
  ifMatch?: string
): Promise<VersionedRecipe> {
  return mode === 'browser-local' ? localUpdateRecipe(id, input, current) : await httpUpdateRecipe(id, input, ifMatch);
}

/**
 * Deletes a recipe. ifMatch works as for updateRecipe (a 412 carrying the current version). A
 * 404 ApiError means another tab or device already deleted it: this call deleted nothing. Returns
 * what restoreDeletedRecipe needs, or undefined when this delete cannot be undone from here.
 */
export async function deleteRecipe(
  id: string,
  mode: StorageMode,
  ifMatch?: string
): Promise<DeletedRecipe | undefined> {
  if (mode === 'browser-local') return await deleteLocalForUndo(id);
  const deleted = await httpDeleteRecipe(id, ifMatch);
  await dropPhotosOf([id]);
  return deleted;
}

/**
 * Puts a deleted recipe back (see httpRestoreDeletedRecipe). Browser-preview mode can do so for the
 * last one deleted in this tab only, and sends nothing.
 */
export async function restoreDeletedRecipe(deleted: DeletedRecipe, mode: StorageMode): Promise<RestoredRecipe> {
  return mode === 'browser-local' ? await undoLocalDelete(deleted) : await httpRestoreDeletedRecipe(deleted);
}

/**
 * Imports recipes in one request, all or nothing. The API reads only the first 100 of a request,
 * so a backup is split first (importPlan.ts). getIdempotencyKey works as for createRecipe, the
 * signal as for loadRecipes.
 */
export async function importRecipes(
  inputs: RecipeInput[],
  mode: StorageMode,
  getIdempotencyKey: () => string,
  signal?: AbortSignal
): Promise<VersionedRecipes> {
  return mode === 'browser-local'
    ? localImportRecipes(inputs)
    : await httpImportRecipes(inputs, getIdempotencyKey(), signal);
}

/**
 * Restores the sample recipes for the signed-in user (see SampleRestoreMode). The API does it
 * server-side; browser-preview mode applies the same rules to localStorage.
 */
export async function restoreSampleRecipes(
  mode: SampleRestoreMode,
  storage: StorageMode
): Promise<SampleRestoreResult & VersionedRecipes> {
  // A sample that was put back has no picture of the user's; it may have replaced one that had.
  if (storage !== 'browser-local') {
    const reset = await httpRestoreSampleRecipes(mode);
    await dropPhotosOf(reset.recipes.map(({ id }) => id));
    return reset;
  }
  const userId = currentLocalUserId();
  const restored = localRestoreSampleRecipes(mode);
  await clearOutLocalPhotos({ userId, recipeIds: restored.recipes.flatMap(({ id }) => sampleIdForms(id)) });
  return restored;
}

/**
 * Deletes the chosen parts of the signed-in user's data, and rejects when none is chosen. Cannot
 * be undone. Browser-preview mode deletes them from that user's local storage (the sample recipes
 * do not come back on their own).
 */
export async function deleteAllMyData(storage: StorageMode, parts: readonly DataPart[]): Promise<DeleteAllResult> {
  if (storage === 'browser-local') {
    // First, and not logged and passed over as elsewhere: the user must not be told that everything is
    // deleted while the pictures are still here.
    if (parts.includes('recipes')) await removeLocalPhotos({ userId: currentLocalUserId() });
    const deleted = localDeleteAllMyData(parts);
    if (parts.includes('recipes')) forgetLocalUndo();
    return deleted;
  }
  const result = await httpDeleteAllMyData(parts);
  // The copies on this device too.
  if (parts.includes('recipes')) await forgetKeptPhotos();
  return result;
}
