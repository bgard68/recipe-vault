// The recipes the site's owner made public, read without a sign-in. This is the one request the demo makes,
// and it carries nothing of the visitor's. The answer is untrusted: every recipe is built anew from it.
import type { PublicRecipe } from '../types/publicRecipe';
import { anySignal } from '../utils/anySignal';
import { ApiError } from '../utils/errors';
import { safeExternalUrl } from '../utils/format';
import { RECIPE_LIMITS } from '../utils/pastedLimits';
import { isPhotoId } from '../utils/photoFormat';
import { isPublicRecipeId } from '../utils/publicRecipeId';
import { API_BASE_URL } from './apiBaseUrl';
import { toSharedRecipe } from './shareApi';

const TIME_LIMIT_MS = 8000;
/** Far above what the API lists (20 recipes of at most 40,000 bytes each). */
const MAX_ANSWER_LENGTH = 4 * 1024 * 1024;
const MAX_RECIPES = 100;

/** Where a public recipe's photo is. `hash` is the `photo` of a PublicRecipe. */
export const publicPhotoUrl = (hash: string): string => `${API_BASE_URL}/api/public/photos/${hash}`;

/** One recipe from the answer, or null when it is not usable. */
function toPublicRecipe(value: unknown): PublicRecipe | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, inDemo, notes, photo } = value as Record<string, unknown>;
  const shared = toSharedRecipe(value);
  if (!isPublicRecipeId(id) || !shared) return null;
  const { imageUrl: _notPublic, sourceUrl, ingredients, ...content } = shared;
  const text = typeof notes === 'string' ? notes.trim() : '';
  if (text.length > RECIPE_LIMITS.MaxNotesLength) return null;
  return {
    ...content,
    id,
    inDemo: inDemo === true,
    // Numbered here: the lines on screen need ids that differ.
    ingredients: ingredients.map((line, i) => ({ ...line, id: `ing-${i + 1}` })),
    notes: text,
    sourceUrl: safeExternalUrl(sourceUrl) ? sourceUrl : undefined,
    photo: isPhotoId(photo) ? photo : undefined,
  };
}

/**
 * Every public recipe. Asks once and gives up after 8 seconds: nobody waits for these. Rejects when the
 * answer is not a list, which must not pass for an empty one: that would take the demo's copies away.
 */
export async function loadPublicRecipes(signal?: AbortSignal): Promise<PublicRecipe[]> {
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
  const body = JSON.parse(text) as { recipes?: unknown } | null;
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
  return [...byId.values()];
}
