import { INITIAL_RECIPES } from '../data/seedRecipes';
import type { Ingredient, Recipe, RecipeInput, StorageMode } from '../types/recipe';
import { isDomException } from '../utils/errors';
import { makeId } from '../utils/format';
import { getApiBearerToken, getCurrentSession } from './authApi';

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
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as Recipe[];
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

  const response = await fetch(url, {
    ...init,
    headers,
  });

  // Automatically force a silent Entra token refresh once if the API returned 401.
  if (response.status === 401 && !retried && token) {
    return authenticatedFetchJson<T>(url, init, true);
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
    throw new Error(message);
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
    await authenticatedFetchJson<{ deleted: boolean }>(
      `${API_BASE_URL}/api/recipes/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    return;
  }

  const userId = currentLocalUserId();
  const next = readLocalRecipes(userId).filter((r) => r.id !== id);
  writeLocalRecipes(userId, next);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Ingredients from an imported file, which is untrusted JSON despite its type: the same rule as
 * the API, so both storage modes import a file alike. The text comes from `item`, or from `name`
 * (common in other apps' exports) when `item` is blank; entries with neither are dropped.
 * Without this, a `name`-only ingredient was stored with no `item` and broke search.
 */
function importedIngredients(value: unknown): Ingredient[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const raw = entry as Record<string, unknown>;
    const item = text(raw.item) || text(raw.name);
    if (!item) return [];
    return [{ id: text(raw.id) || makeId('ing'), amount: text(raw.amount), unit: text(raw.unit), item }];
  });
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
  const created: Recipe[] = inputs
    .filter((i) => i.title?.trim())
    .map((input) => ({
      ...input,
      ingredients: importedIngredients(input.ingredients),
      id: makeId('recipe'),
      userId,
      createdAt: now,
      updatedAt: now,
    }));

  writeLocalRecipes(userId, [...created, ...readLocalRecipes(userId)]);
  return created;
}
