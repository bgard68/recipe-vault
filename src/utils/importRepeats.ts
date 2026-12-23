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
  /** How many photos 'skip' adds to recipes that are in the list without one. */
  photosToAdd?: number;
}

/** 'skip': import only the others, and the missing photos. 'copies': import all. 'cancel': import nothing. */
export type RepeatsChoice = 'skip' | 'copies' | 'cancel';

/** Resolves with the user's choice, or with 'cancel' when the signal aborts first. */
export type AskAboutRepeats = (found: FoundRepeats, signal: AbortSignal) => Promise<RepeatsChoice>;

const NO_IDS = { recipeId: () => '', ingredientId: () => '', userId: '' };

/**
 * Everything in a recipe except its ids, owner and dates, as an import would save it: cleaned by
 * the API's rules and without http links. Null when it has no title. A field added to Recipe later
 * is compared too, so two recipes that differ in it do not count as the same. `photo` is not: it only
 * names a picture on the server, and a backup leaves it out.
 */
function contentOf(recipe: unknown): string | null {
  const clean = sanitizeRecipe(withoutHttpLinks(recipe).recipe, NO_IDS, '');
  if (!clean) return null;
  const ingredients = clean.ingredients.map((ingredient) => ({ ...ingredient, id: '' }));
  // JSON.stringify leaves out a field that is undefined.
  return JSON.stringify({ ...clean, ingredients, id: '', userId: '', createdAt: '', updatedAt: '', photo: undefined });
}

/** A 32-bit FNV-1a hash of the whole text, started from `seed`. */
function hashOf(text: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash;
}

/**
 * Finds the listed recipes with a given content; the same content always gives the same array. Not a
 * plain Map by text: with long texts of equal length, a Set of them took over a minute for 5,000
 * recipes in Node (V8), against about a second here. The hash only picks the texts to compare; its
 * random seed makes it harder to write a file that collides.
 */
function finderIn(listed: readonly Recipe[]): (text: string | null) => readonly Recipe[] | undefined {
  const seed = Math.floor(Math.random() * 2 ** 32) | 0;
  const byHash = new Map<number, { text: string; recipes: Recipe[] }[]>();
  for (const recipe of listed) {
    const text = contentOf(recipe);
    if (text === null) continue;
    const hash = hashOf(text, seed);
    const sameHash = byHash.get(hash) ?? [];
    byHash.set(hash, sameHash);
    const same = sameHash.find((one) => one.text === text);
    if (same) same.recipes.push(recipe);
    else sameHash.push({ text, recipes: [recipe] });
  }
  return (text) =>
    text === null ? undefined : byHash.get(hashOf(text, seed))?.find((one) => one.text === text)?.recipes;
}

/**
 * Splits a file's recipes into those the list already has and the rest. Only the same content
 * counts, rating and favorite included. Each recipe is read once, so the time grows with the size
 * of the file and the list, not with their product. `listedAs` has the recipes in the list that each
 * repeated entry is the same as.
 */
export function splitRepeats(
  entries: readonly ImportEntry[],
  listed: readonly Recipe[]
): { repeated: ImportEntry[]; fresh: ImportEntry[]; listedAs: ReadonlyMap<ImportEntry, readonly Recipe[]> } {
  const find = finderIn(listed);
  const listedAs = new Map<ImportEntry, readonly Recipe[]>();
  const fresh: ImportEntry[] = [];
  for (const entry of entries) {
    const same = find(contentOf(entry.recipe));
    if (same) listedAs.set(entry, same);
    else fresh.push(entry);
  }
  return { repeated: [...listedAs.keys()], fresh, listedAs };
}
