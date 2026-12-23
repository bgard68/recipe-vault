// Telling a real edit conflict apart from one our own retry caused.
//
// The retry policy resends a PUT after a network failure, a timeout or a 502/503/504. If the
// first attempt was in fact saved before its answer was lost, the recipe's version changed, so
// the resend's If-Match no longer matches and the API answers 412, although nobody else touched
// the recipe. Then the recipe as stored now holds exactly what we sent: that is a success.
import type { Recipe, RecipeInput } from '../types/recipe.ts';
import { isPreconditionFailed } from '../utils/errors.ts';
import { RECIPE_LIMITS } from '../utils/pastedLimits.ts';
import { stableStringify } from './idempotencyKey.ts';

/** A recipe as read from the API, with its version. */
export interface VersionedRecipe {
  recipe: Recipe;
  etag: string | null;
}

// What the server stores for a sent value, mirroring RecipeBuilder.Build and RecipeRules in
// server/src/RecipeVault.Domain/Recipes. Kept deliberately partial: whenever the stored value
// cannot be predicted for certain (an out-of-range category, a non-finite number, a URL the two
// parsers might write differently), the field counts as NOT matching, and the user gets the
// conflict dialog. So drift between this and the server can only cost a needless dialog, never
// declare someone else's change to be ours.
const NUMBER_RANGES: Record<string, { min: number; max: number }> = {
  prepTime: RECIPE_LIMITS.PrepTime,
  cookTime: RECIPE_LIMITS.CookTime,
  servings: RECIPE_LIMITS.Servings,
  rating: { min: 0, max: 5 },
};
const TRIMMED_TEXT = new Set(['title', 'description', 'notes']);
const LINKS = new Set(['imageUrl', 'sourceUrl']);

const isBlank = (value: unknown) => value === undefined || value === null || value === '';
const trimmedStrings = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((v) => typeof v === 'string') ? value.map((v: string) => v.trim()) : null;

function numberMatches(sent: unknown, stored: unknown, { min, max }: { min: number; max: number }): boolean {
  // A missing or non-finite number keeps the existing value on the server: not predictable.
  if (typeof sent !== 'number' || !Number.isFinite(sent)) return false;
  return stored === Math.min(max, Math.max(min, Math.floor(sent + 0.5)));
}

function linkMatches(sent: unknown, stored: unknown): boolean {
  if (typeof sent !== 'string') return false;
  const trimmed = sent.trim();
  if (trimmed === '') return isBlank(stored);
  let href: string;
  try {
    href = new URL(trimmed).href;
  } catch (err) {
    // new URL throws TypeError for an unparseable link; the server would have refused it, so
    // it cannot be what is stored. Anything else is unexpected and rethrown.
    if (!(err instanceof TypeError)) throw err;
    return false;
  }
  return stored === trimmed || stored === href;
}

function tagsMatch(sent: unknown, stored: unknown): boolean {
  const tags = trimmedStrings(sent);
  if (!tags) return false;
  const expected = [...new Set(tags.map((t) => t.toLowerCase()).filter(Boolean))].slice(0, RECIPE_LIMITS.MaxTags);
  return stableStringify(expected) === stableStringify(stored);
}

function stepsMatch(sent: unknown, stored: unknown): boolean {
  const steps = trimmedStrings(sent);
  return steps !== null && stableStringify(steps.filter(Boolean)) === stableStringify(stored);
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : null);

/**
 * The server drops ingredients with a blank item, trims every text, and gives an ingredient sent
 * without an id a new id of its own. So an id is compared only when we sent one.
 */
function ingredientsMatch(sent: unknown, stored: unknown): boolean {
  if (!Array.isArray(sent) || !Array.isArray(stored)) return false;
  const expected = sent
    .map((i: unknown) => (typeof i === 'object' && i !== null ? (i as Record<string, unknown>) : {}))
    .map((i) => ({ id: text(i.id) || null, amount: text(i.amount) ?? '', unit: text(i.unit) ?? '', item: text(i.item) ?? '' }))
    .filter((i) => i.item.length > 0);
  if (expected.length !== stored.length) return false;
  return expected.every((want, index) => {
    const got = stored[index] as Record<string, unknown> | null;
    return (
      typeof got === 'object' &&
      got !== null &&
      (want.id === null || got.id === want.id) &&
      got.amount === want.amount &&
      got.unit === want.unit &&
      got.item === want.item
    );
  });
}

function fieldMatches(field: string, sent: unknown, stored: unknown): boolean {
  if (field in NUMBER_RANGES) return numberMatches(sent, stored, NUMBER_RANGES[field]);
  if (TRIMMED_TEXT.has(field)) return typeof sent === 'string' && stored === sent.trim();
  if (LINKS.has(field)) return linkMatches(sent, stored);
  if (field === 'tags') return tagsMatch(sent, stored);
  if (field === 'steps') return stepsMatch(sent, stored);
  if (field === 'ingredients') return ingredientsMatch(sent, stored);
  // category, difficulty, favorite: stored as sent when valid. Anything else must be identical.
  return stableStringify(sent) === stableStringify(stored);
}

/**
 * True when every field we sent holds, in `current`, the value the server would have stored for
 * it. A field that was not on the wire (undefined, which JSON.stringify leaves out) is not
 * compared: the server keeps the existing value for a field that is not sent.
 */
export function sentFieldsMatch(sent: Partial<RecipeInput>, current: Recipe): boolean {
  const wire = JSON.parse(JSON.stringify(sent)) as Record<string, unknown>;
  const stored = current as unknown as Record<string, unknown>;
  const fields = Object.keys(wire);
  // Nothing sent proves nothing: never call that a match.
  return fields.length > 0 && fields.every((field) => fieldMatches(field, wire[field], stored[field]));
}

/**
 * Given the error from a conditional PUT, returns the stored recipe when the error is a 412 on a
 * resent request and the stored recipe already holds what we sent (our own earlier attempt was
 * saved). Returns null when it is a real conflict, or not a retried 412 at all; the caller then
 * handles the original error. Errors from fetchCurrent propagate: the outcome is unknown.
 */
export async function resolveRetriedConflict(
  err: unknown,
  sent: Partial<RecipeInput>,
  fetchCurrent: () => Promise<VersionedRecipe>
): Promise<VersionedRecipe | null> {
  if (!isPreconditionFailed(err) || !err.retried) return null;
  const current = await fetchCurrent();
  return sentFieldsMatch(sent, current.recipe) ? current : null;
}
