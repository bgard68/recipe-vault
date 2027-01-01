// The public recipes as last read, one list for the whole page: the demo's list, its restored samples and
// every recipe photo use it. They are the same for everybody, so it does not end with a session.
import { SAMPLE_PHOTOS } from '../data/samplePhotos';
import type { PublicDemo, PublicRecipe } from '../types/publicRecipe';
import { reportError } from '../utils/errors';
import { loadPublicDemo, publicPhotoUrl } from './publicRecipesApi';

let demo: PublicDemo | null = null;
let readAt = 0;
/** The newest load. Kept after it ended, failed or not, so that a page load asks once. */
let newest: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Null until they are read, and when they could not be. */
export function getPublicRecipes(): readonly PublicRecipe[] | null {
  return demo?.recipes ?? null;
}

/** The same with the app's recipes that are turned off. A new object for each load that worked. */
export function getPublicDemo(): PublicDemo | null {
  return demo;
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
    let read: PublicDemo;
    try {
      read = await loadPublicDemo();
    } catch (err) {
      // Whatever it is, nobody asked for these recipes and the app works without them, so it is told to
      // a developer only. A sleeping API, which does not answer in time, is the usual reason.
      reportError('Load the public recipes', err);
      return;
    }
    // A load that began later knows better.
    if (newest !== run) return;
    demo = read;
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

/**
 * The public photo of a copy, until the copy is renamed: it may then be another dish. One that stands for a
 * recipe of the app, in the demo or for new accounts, and has its photo, shows the app's own file.
 */
export function publicPhotoOf(id: string, title: string): string | undefined {
  const recipe = demo?.recipes.find((r) => r.id === id);
  if (recipe?.title !== title) return undefined;
  if (recipe.photo) return publicPhotoUrl(recipe.photo);
  const photoOf = recipe.appPhoto ? recipe.replaces : recipe.appPhotoOf;
  return photoOf === undefined ? undefined : SAMPLE_PHOTOS[photoOf];
}

/** Test seam only: as after a page load. */
export function forgetPublicRecipesForTests(): void {
  demo = null;
  newest = null;
}
