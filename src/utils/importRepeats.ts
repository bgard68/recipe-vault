// Which recipes of a backup the list already has. Pure: useImportExport asks the user about them.
import { sanitizeRecipe } from '../api/recipeSanitize';
import type { Recipe } from '../types/recipe';
import { withoutHttpLinks } from './format';
import type { ImportEntry } from './importPlan';

/** The recipes of a file that the list already has. */
export interface FoundRepeats {
  /** Every recipe in the file that has a title. */
  total: number;
  repeated: ImportEntry[];
}

/** 'skip': import only the others. 'copies': import all. 'cancel': import nothing. */
export type RepeatsChoice = 'skip' | 'copies' | 'cancel';

/** Resolves with the user's choice, or with 'cancel' when the signal aborts first. */
export type AskAboutRepeats = (found: FoundRepeats, signal: AbortSignal) => Promise<RepeatsChoice>;

const NO_IDS = { recipeId: () => '', ingredientId: () => '', userId: '' };

/**
 * Everything in a recipe except its ids, owner and dates, as an import would save it: cleaned by
 * the API's rules and without http links. Null when it has no title. A field added to Recipe later
 * is compared too, so two recipes that differ in it do not count as the same.
 */
function contentOf(recipe: unknown): string | null {
  const clean = sanitizeRecipe(withoutHttpLinks(recipe).recipe, NO_IDS, '');
  if (!clean) return null;
  const ingredients = clean.ingredients.map((ingredient) => ({ ...ingredient, id: '' }));
  return JSON.stringify({ ...clean, ingredients, id: '', userId: '', createdAt: '', updatedAt: '' });
}

/** A 32-bit FNV-1a hash of the whole text, started from `seed`. */
function hashOf(text: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash;
}

/**
 * Tells whether a text is one of `texts`. Not a plain Set: with long texts of equal length, one
 * took over a minute for 5,000 recipes in Node (V8), against about a second here. The hash only
 * picks the texts to compare; its random seed makes it harder to write a file that collides.
 */
function membership(texts: readonly (string | null)[]): (text: string | null) => boolean {
  const seed = Math.floor(Math.random() * 2 ** 32) | 0;
  const byHash = new Map<number, string[]>();
  for (const text of texts) {
    if (text === null) continue;
    const hash = hashOf(text, seed);
    const same = byHash.get(hash);
    if (same) same.push(text);
    else byHash.set(hash, [text]);
  }
  return (text) => text !== null && (byHash.get(hashOf(text, seed))?.includes(text) ?? false);
}

/**
 * Splits a file's recipes into those the list already has and the rest. Only the same content
 * counts, rating and favorite included. Each recipe is read once, so the time grows with the size
 * of the file and the list, not with their product.
 */
export function splitRepeats(
  entries: readonly ImportEntry[],
  listed: readonly Recipe[]
): { repeated: ImportEntry[]; fresh: ImportEntry[] } {
  const isListed = membership(listed.map(contentOf));
  const repeated: ImportEntry[] = [];
  const fresh: ImportEntry[] = [];
  for (const entry of entries) (isListed(contentOf(entry.recipe)) ? repeated : fresh).push(entry);
  return { repeated, fresh };
}
