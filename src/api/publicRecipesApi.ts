// The recipes the site's owner made public, read without a sign-in. This is the one request the demo makes,
// and it carries nothing of the visitor's. The answer is untrusted: every recipe is built anew from it.
import { DEMO_RECIPES } from '../data/demoRecipes';
import type { PublicDemo, PublicRecipe } from '../types/publicRecipe';
import { anySignal } from '../utils/anySignal';
import { ApiError } from '../utils/errors';
import { safeExternalUrl } from '../utils/format';
import { RECIPE_LIMITS } from '../utils/pastedLimits';
import { isPhotoId } from '../utils/photoFormat';
import { isPublicRecipeId } from '../utils/publicRecipeId';
import { API_BASE_URL } from './apiBaseUrl';
import { toSharedRecipe } from './shareApi';

const TIME_LIMIT_MS = 8000;
/** About twice what the API lists at most (50 recipes of 40,000 bytes each). */
const MAX_ANSWER_LENGTH = 4 * 1024 * 1024;
const MAX_RECIPES = 100;
const MAX_HIDDEN = 100;

const BUILT_IN_IDS: ReadonlySet<unknown> = new Set(DEMO_RECIPES.map(({ id }) => id));
const isBuiltInId = (value: unknown): value is string => BUILT_IN_IDS.has(value);

/** Where a public recipe's photo is. `hash` is the `photo` of a PublicRecipe. */
export const publicPhotoUrl = (hash: string): string => `${API_BASE_URL}/api/public/photos/${hash}`;

/** One recipe from the answer, or null when it is not usable. */
function toPublicRecipe(value: unknown): PublicRecipe | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, inDemo, notes, photo, replaces, appPhoto, appPhotoOf } = value as Record<string, unknown>;
  const shared = toSharedRecipe(value);
  if (!isPublicRecipeId(id) || !shared) return null;
  const { imageUrl: _notPublic, sourceUrl, ingredients, ...content } = shared;
  const text = typeof notes === 'string' ? notes.trim() : '';
  if (text.length > RECIPE_LIMITS.MaxNotesLength) return null;
  const standsFor = inDemo === true && isBuiltInId(replaces) ? replaces : undefined;
  return {
    ...content,
    id,
    inDemo: inDemo === true,
    // Numbered here: the lines on screen need ids that differ.
    ingredients: ingredients.map((line, i) => ({ ...line, id: `ing-${i + 1}` })),
    notes: text,
    sourceUrl: safeExternalUrl(sourceUrl) ? sourceUrl : undefined,
    photo: isPhotoId(photo) ? photo : undefined,
    ...(standsFor !== undefined && { replaces: standsFor }),
    ...(standsFor !== undefined && appPhoto === true && { appPhoto: true }),
    ...(inDemo === false && appPhoto === true && isBuiltInId(appPhotoOf) && { appPhotoOf }),
  };
}

/** Of several that stand for the same recipe only the first does. The others are ordinary public recipes. */
function oneForEach(recipes: Iterable<PublicRecipe>): PublicRecipe[] {
  const replaced = new Set<string>();
  return Array.from(recipes, (recipe) => {
    const { replaces, appPhoto: _ofReplaced, ...ordinary } = recipe;
    if (replaces === undefined) return recipe;
    if (replaced.has(replaces)) return ordinary;
    replaced.add(replaces);
    return recipe;
  });
}

/** The app's recipes that the owner turned off. Anything else in the answer is left out. */
function toHidden(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_HIDDEN) {
    throw new Error('The answer was not a list of hidden recipes.');
  }
  return [...new Set((value as unknown[]).filter(isBuiltInId))];
}

/** Every public recipe; see loadPublicDemo. */
export async function loadPublicRecipes(signal?: AbortSignal): Promise<PublicRecipe[]> {
  return [...(await loadPublicDemo(signal)).recipes];
}

/**
 * Every public recipe, and which of the app's own the demo leaves out. Asks once and gives up after 8
 * seconds: nobody waits for these. Rejects when the answer is not such a list, which must not pass for an
 * empty one: that would take the demo's copies away.
 */
export async function loadPublicDemo(signal?: AbortSignal): Promise<PublicDemo> {
  const timeLimit = AbortSignal.timeout(TIME_LIMIT_MS);
  const response = await fetch(`${API_BASE_URL}/api/public/recipes`, {
    method: 'GET',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: signal ? anySignal([signal, timeLimit]) : timeLimit,
  });
  if (!response.ok) throw new ApiError(`Request failed (${response.status})`, response.status);
  const text = await response.text();
  if (text.length > MAX_ANSWER_LENGTH) throw new Error('The list of public recipes was too long.');
  const body = JSON.parse(text) as { recipes?: unknown; hidden?: unknown } | null;
  const listed = body?.recipes;
  if (!Array.isArray(listed) || listed.length > MAX_RECIPES) {
    throw new Error('The answer was not a list of public recipes.');
  }
  const byId = new Map<string, PublicRecipe>();
  for (const entry of listed) {
    const recipe = toPublicRecipe(entry);
    // The first of two with one id, as a list with both could not be shown.
    if (recipe && !byId.has(recipe.id)) byId.set(recipe.id, recipe);
  }
  return { recipes: oneForEach(byId.values()), hidden: toHidden(body?.hidden) };
}
