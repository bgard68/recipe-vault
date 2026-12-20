import { INITIAL_RECIPES } from '../data/seedRecipes';
import type { Recipe, RecipeInput, StorageMode } from '../types/recipe';
import { ApiError, isAlreadyGone, isDomException } from '../utils/errors';
import { makeId } from '../utils/format';
import { getApiBearerToken, getCurrentSession } from './authApi';
import { fetchWithRetry, type RetryRequestOptions } from './fetchWithRetry';
import { sanitizeRecipe } from './recipeSanitize';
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

async function authenticatedFetchJson<T>(
  url: string,
  init?: RequestInit,
  options: RetryRequestOptions = {},
  retried = false
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }

  const token = await getApiBearerToken(retried);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  // Transient failures (429, 502-504, network) are retried inside fetchWithRetry; a 401 is
  // returned as-is and handled just below, separately from those retries.
  const response = await fetchWithRetry(url, { ...init, headers }, options);

  // Automatically force a silent Entra token refresh once if the API returned 401.
  if (response.status === 401 && !retried && token) {
    // One resend with the fresh token, without a second round of retries.
    return authenticatedFetchJson<T>(url, init, { ...options, maxAttempts: 1 }, true);
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const err = (await response.json()) as { error?: string } | null;
      if (err?.error) message = err.error;
    } catch (err) {
      // response.json() throws SyntaxError when the error body is not JSON (for example a
      // gateway's HTML page) and TypeError when the body stream fails mid-read. The status-code
      // message set above is still thrown just below, so nothing is lost. Anything else is a
      // bug and is rethrown.
      if (!(err instanceof SyntaxError || err instanceof TypeError)) throw err;
    }
    throw new ApiError(message, response.status);
  }

  return (await response.json()) as T;
}

export async function loadRecipes(mode: StorageMode): Promise<LoadResult> {
  const userId = currentLocalUserId();

  if (mode === 'browser-local') {
    return {
      recipes: readLocalRecipes(userId),
      storage: 'browser-local',
    };
  }

  const data = await authenticatedFetchJson<{
    storage: 'cosmos' | 'local-file';
    recipes: Recipe[];
  }>(`${API_BASE_URL}/api/recipes`);

  return {
    recipes: data.recipes,
    storage: data.storage,
  };
}

export async function createRecipe(
  input: RecipeInput,
  mode: StorageMode
): Promise<Recipe> {
  if (mode !== 'browser-local') {
    return authenticatedFetchJson<Recipe>(`${API_BASE_URL}/api/recipes`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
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
  return recipe;
}

export async function updateRecipe(
  id: string,
  input: Partial<RecipeInput>,
  current: Recipe,
  mode: StorageMode
): Promise<Recipe> {
  if (mode !== 'browser-local') {
    return authenticatedFetchJson<Recipe>(`${API_BASE_URL}/api/recipes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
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
  return updated;
}

export async function deleteRecipe(id: string, mode: StorageMode): Promise<void> {
  if (mode !== 'browser-local') {
    try {
      await authenticatedFetchJson<{ deleted: boolean }>(
        `${API_BASE_URL}/api/recipes/${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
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

export async function importRecipes(
  inputs: RecipeInput[],
  mode: StorageMode
): Promise<Recipe[]> {
  if (mode !== 'browser-local') {
    const result = await authenticatedFetchJson<{
      importedCount: number;
      recipes: Recipe[];
    }>(`${API_BASE_URL}/api/recipes/import`, {
      method: 'POST',
      body: JSON.stringify({ recipes: inputs }),
    });
    return result.recipes;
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
  return created;
}

/**
 * Restores the sample recipes for the signed-in user (see SampleRestoreMode). The API does it
 * server-side; browser-preview mode applies the same rules to localStorage.
 */
export async function restoreSampleRecipes(
  mode: SampleRestoreMode,
  storage: StorageMode
): Promise<SampleRestoreResult> {
  if (storage !== 'browser-local') {
    return authenticatedFetchJson<SampleRestoreResult>(
      `${API_BASE_URL}/api/recipes/samples/restore`,
      { method: 'POST', body: JSON.stringify({ mode }) }
    );
  }

  const userId = currentLocalUserId();
  const { next, restored } = restoreSamplesInList(
    readLocalRecipes(userId),
    mode,
    userId,
    new Date().toISOString()
  );
  writeLocalRecipes(userId, next);
  return { restoredCount: restored.length, recipes: restored };
}
