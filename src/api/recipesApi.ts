import { INITIAL_RECIPES } from '../data/seedRecipes';
import type { Recipe, RecipeInput, StorageMode } from '../types/recipe';
import { ApiError, isAlreadyGone, isDomException } from '../utils/errors';
import { makeId } from '../utils/format';
import { API_WAKE_BUDGET_MS } from './apiWakeup';
import { authenticatedFetch, type AuthenticatedFetchDependencies, type FetchedJson } from './authenticatedFetch';
import { getApiBearerToken, getCurrentSession } from './authApi';
import { type RetryRequestOptions } from './fetchWithRetry';
import {
  createRecipeRequest,
  deleteRecipeRequest,
  getRecipeRequest,
  importRecipesRequest,
  updateRecipeRequest,
} from './recipeRequests';
import { sanitizeRecipe } from './recipeSanitize';
import { parseEtagMap } from './recipeVersions';
import { resolveRetriedConflict, type VersionedRecipe } from './retriedConflict';
import {
  restoreSamplesInList,
  type SampleRestoreMode,
  type SampleRestoreResult,
} from './sampleRestore';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '').replace(/\/+$/, '');

function storageKeyForUser(userId: string): string {
  return `recipe-vault.recipes.v3.${userId}`;
}

export interface LoadResult {
  recipes: Recipe[];
  storage: StorageMode;
  /** Recipe id -> version; empty in browser-preview mode and from an API that sends none. */
  etags: Map<string, string>;
}

export type { VersionedRecipe };

/** Imported or restored recipes with their versions (see LoadResult.etags). */
export interface VersionedRecipes {
  recipes: Recipe[];
  etags: Map<string, string>;
}

function readLocalRecipes(userId: string): Recipe[] {
  const key = storageKeyForUser(userId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      const seeded = INITIAL_RECIPES.map((r) => ({ ...r, userId }));
      localStorage.setItem(key, JSON.stringify(seeded));
      return seeded;
    }
    const parsed: unknown = JSON.parse(raw);
    // Stored records were written by older versions or by imports that were not checked, so
    // they are checked on the way out too; a record with no title is left out.
    if (Array.isArray(parsed)) {
      const now = new Date().toISOString();
      return parsed.flatMap((r) => sanitizeRecipe(r, localIds(userId), now) ?? []);
    }
  } catch (err) {
    // localStorage.getItem/setItem throw a SecurityError DOMException when the browser blocks
    // storage (some private modes) and setItem throws QuotaExceededError when it is full;
    // JSON.parse throws SyntaxError on corrupt data. In each case browser-preview mode can only
    // show the sample recipes, which is what happens below. Saving still fails loudly: see
    // writeLocalRecipes. Anything else is a bug and is rethrown.
    if (!(err instanceof SyntaxError || isDomException(err, 'SecurityError', 'QuotaExceededError'))) {
      throw err;
    }
  }
  return INITIAL_RECIPES.map((r) => ({ ...r, userId }));
}

// No catch: when the browser's storage is full or blocked, setItem throws, and the caller's
// handler shows the error. Swallowing it here made the UI report a save that was never kept.
function writeLocalRecipes(userId: string, recipes: Recipe[]): void {
  localStorage.setItem(storageKeyForUser(userId), JSON.stringify(recipes));
}

function currentLocalUserId(): string {
  return getCurrentSession()?.userId ?? 'local-preview-user';
}

const DEFAULT_API_DEPENDENCIES: AuthenticatedFetchDependencies = { getToken: getApiBearerToken };
let apiDependencies = DEFAULT_API_DEPENDENCIES;

/**
 * Test seam only: replaces the token source and the fetch the API calls go through, so a test
 * can drive updateRecipe end to end against a scripted server. Returns a function that puts the
 * real ones back. Production code never calls this.
 */
export function replaceApiDependenciesForTests(deps: AuthenticatedFetchDependencies): () => void {
  apiDependencies = deps;
  return () => {
    apiDependencies = DEFAULT_API_DEPENDENCIES;
  };
}

// Stays async (it was before the token and 401 logic moved to authenticatedFetch.ts) so anything
// that throws here reaches callers as a rejection, like every other API call.
async function authenticatedFetchJson<T>(
  url: string,
  init?: RequestInit,
  options: RetryRequestOptions = {}
): Promise<T> {
  return (await authenticatedFetchVersioned<T>(url, init, options)).body;
}

/** As authenticatedFetchJson, keeping the response's ETag. */
async function authenticatedFetchVersioned<T>(
  url: string,
  init?: RequestInit,
  options: RetryRequestOptions = {}
): Promise<FetchedJson<T>> {
  return await authenticatedFetch<T>(url, init, options, apiDependencies);
}

export async function loadRecipes(mode: StorageMode): Promise<LoadResult> {
  const userId = currentLocalUserId();

  if (mode === 'browser-local') {
    return {
      recipes: readLocalRecipes(userId),
      storage: 'browser-local',
      etags: new Map(),
    };
  }

  const data = await authenticatedFetchJson<{
    storage: 'cosmos' | 'local-file';
    recipes: Recipe[];
    etags?: unknown;
  }>(`${API_BASE_URL}/api/recipes`);

  return {
    recipes: data.recipes,
    storage: data.storage,
    etags: parseEtagMap(data.etags),
  };
}

/**
 * The recipe as stored now, with its version. Used to reload a recipe after a conflict. In
 * browser-preview mode a missing recipe throws a 404 ApiError, as the API would.
 */
export async function getRecipe(id: string, mode: StorageMode): Promise<VersionedRecipe> {
  if (mode !== 'browser-local') {
    const { url, init, options } = getRecipeRequest(API_BASE_URL, id);
    const { body, etag } = await authenticatedFetchVersioned<Recipe>(url, init, options);
    return { recipe: body, etag };
  }
  const recipe = readLocalRecipes(currentLocalUserId()).find((r) => r.id === id);
  if (!recipe) throw new ApiError('Recipe not found.', 404);
  return { recipe, etag: null };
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
  if (mode !== 'browser-local') {
    const { url, init, options } = createRecipeRequest(API_BASE_URL, input, getIdempotencyKey());
    const { body, etag } = await authenticatedFetchVersioned<Recipe>(url, init, options);
    return { recipe: body, etag };
  }

  const userId = currentLocalUserId();
  const now = new Date().toISOString();
  const recipe: Recipe = {
    ...input,
    id: makeId('recipe'),
    userId,
    createdAt: now,
    updatedAt: now,
  };
  const next = [recipe, ...readLocalRecipes(userId)];
  writeLocalRecipes(userId, next);
  return { recipe, etag: null };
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
  if (mode !== 'browser-local') {
    const { url, init, options } = updateRecipeRequest(API_BASE_URL, id, input, ifMatch);
    try {
      const { body, etag } = await authenticatedFetchVersioned<Recipe>(url, init, options);
      return { recipe: body, etag };
    } catch (err) {
      const ours = await resolveRetriedConflict(err, input, () => getRecipe(id, mode));
      if (ours) return ours;
      throw err;
    }
  }

  const userId = currentLocalUserId();
  const updated: Recipe = {
    ...current,
    ...input,
    id: current.id,
    userId: current.userId,
    updatedAt: new Date().toISOString(),
  };
  const next = readLocalRecipes(userId).map((r) => (r.id === id ? updated : r));
  writeLocalRecipes(userId, next);
  return { recipe: updated, etag: null };
}

/**
 * Deletes a recipe. ifMatch works as for updateRecipe: a 412 ApiError, carrying the current
 * version, means the recipe changed since that version was read.
 */
export async function deleteRecipe(id: string, mode: StorageMode, ifMatch?: string): Promise<void> {
  if (mode !== 'browser-local') {
    const { url, init, options } = deleteRecipeRequest(API_BASE_URL, id, ifMatch);
    try {
      await authenticatedFetchJson<{ deleted: boolean }>(url, init, options);
    } catch (err) {
      // A 404 means the recipe is already gone: an earlier attempt that a retry repeated, or
      // another tab, deleted it. DELETE is idempotent, so that is the outcome the user asked
      // for. Every other failure is rethrown unchanged.
      if (!isAlreadyGone(err)) throw err;
    }
    return;
  }

  const userId = currentLocalUserId();
  const next = readLocalRecipes(userId).filter((r) => r.id !== id);
  writeLocalRecipes(userId, next);
}

function localIds(userId: string) {
  return { userId, recipeId: () => makeId('recipe'), ingredientId: () => makeId('ing') };
}

/** Imports a backup. getIdempotencyKey works as for createRecipe. */
export async function importRecipes(
  inputs: RecipeInput[],
  mode: StorageMode,
  getIdempotencyKey: () => string
): Promise<VersionedRecipes> {
  if (mode !== 'browser-local') {
    const { url, init, options } = importRecipesRequest(API_BASE_URL, inputs, getIdempotencyKey());
    const result = await authenticatedFetchJson<{
      importedCount: number;
      recipes: Recipe[];
      etags?: unknown;
    }>(url, init, options);
    return { recipes: result.recipes, etags: parseEtagMap(result.etags) };
  }

  const userId = currentLocalUserId();
  const now = new Date().toISOString();
  // The file is untrusted JSON despite its type. Each entry is rebuilt field by field, as a new
  // recipe: an id or timestamps in the file are not kept. Untitled entries are skipped.
  const created: Recipe[] = (inputs as unknown[]).flatMap((entry) => {
    const fresh = isPlainObject(entry) ? { ...entry, id: undefined, createdAt: now, updatedAt: now } : entry;
    const recipe = sanitizeRecipe(fresh, localIds(userId), now);
    return recipe ? [recipe] : [];
  });

  writeLocalRecipes(userId, [...created, ...readLocalRecipes(userId)]);
  return { recipes: created, etags: new Map() };
}

/**
 * Restores the sample recipes for the signed-in user (see SampleRestoreMode). The API does it
 * server-side; browser-preview mode applies the same rules to localStorage.
 */
export async function restoreSampleRecipes(
  mode: SampleRestoreMode,
  storage: StorageMode
): Promise<SampleRestoreResult & VersionedRecipes> {
  if (storage !== 'browser-local') {
    const result = await authenticatedFetchJson<SampleRestoreResult & { etags?: unknown }>(
      `${API_BASE_URL}/api/recipes/samples/restore`,
      { method: 'POST', body: JSON.stringify({ mode }) },
      // An unkeyed POST is never resent after a timeout (it might have been applied), so its one
      // attempt gets the whole time the API may need to wake up, not a single attempt's share.
      { attemptTimeoutMs: API_WAKE_BUDGET_MS }
    );
    return { ...result, etags: parseEtagMap(result.etags) };
  }

  const userId = currentLocalUserId();
  const { next, restored } = restoreSamplesInList(
    readLocalRecipes(userId),
    mode,
    userId,
    new Date().toISOString()
  );
  writeLocalRecipes(userId, next);
  return { restoredCount: restored.length, recipes: restored, etags: new Map() };
}
