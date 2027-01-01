// The public recipes as last read, one list for the whole page: the demo's list, its restored samples and
// every recipe photo use it. They are the same for everybody, so it does not end with a session.
import type { PublicRecipe } from '../types/publicRecipe';
import { reportError } from '../utils/errors';
import { loadPublicRecipes, publicPhotoUrl } from './publicRecipesApi';

let recipes: readonly PublicRecipe[] | null = null;
let readAt = 0;
/** The newest load. Kept after it ended, failed or not, so that a page load asks once. */
let newest: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Null until they are read, and when they could not be. */
export function getPublicRecipes(): readonly PublicRecipe[] | null {
  return recipes;
}

/** When they were asked for (Date.now), to tell which of two tabs has the later list. */
export function publicRecipesReadAt(): number {
  return readAt;
}

/** Calls `listener` after each load that worked. Returns the way to stop. */
export function subscribeToPublicRecipes(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Reads them again, for the owner after a change. Never rejects: what was read before stays then. */
export function reloadPublicRecipes(): Promise<void> {
  const load = async () => {
    const askedAt = Date.now();
    let read: PublicRecipe[];
    try {
      read = await loadPublicRecipes();
    } catch (err) {
      // Whatever it is, nobody asked for these recipes and the app works without them, so it is told to
      // a developer only. A sleeping API, which does not answer in time, is the usual reason.
      reportError('Load the public recipes', err);
      return;
    }
    // A load that began later knows better.
    if (newest !== run) return;
    recipes = read;
    readAt = askedAt;
    for (const listener of [...listeners]) listener();
  };
  const run = load();
  newest = run;
  return run;
}

/** Reads them unless this page has asked before. Never rejects. */
export function loadPublicRecipesOnce(): Promise<void> {
  return newest ?? reloadPublicRecipes();
}

/** The public photo of a copy, until the copy is renamed: it may then be another dish. */
export function publicPhotoOf(id: string, title: string): string | undefined {
  const recipe = recipes?.find((r) => r.id === id);
  return recipe?.photo && recipe.title === title ? publicPhotoUrl(recipe.photo) : undefined;
}

/** Test seam only: as after a page load. */
export function forgetPublicRecipesForTests(): void {
  recipes = null;
  newest = null;
}
