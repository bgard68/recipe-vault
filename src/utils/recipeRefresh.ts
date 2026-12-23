import { stableStringify } from '../api/idempotencyKey';
import type { LoadResult } from '../api/recipeResults';
import type { Recipe } from '../types/recipe';

/** A listed recipe as it was when a refresh started. */
export interface ListedRecipe {
  recipe: Recipe;
  /** Undefined when no version is known, as in browser-only mode. */
  version: string | undefined;
}

/** What a refresh found to be different from the list. */
export interface RecipeListDiff {
  changed: ReadonlyMap<string, Recipe>;
  removed: ReadonlySet<string>;
  added: readonly Recipe[];
}

function isSame({ recipe, version }: ListedRecipe, read: Recipe, readVersion: string | undefined): boolean {
  if (version !== undefined && readVersion !== undefined) return version === readVersion;
  return stableStringify(recipe) === stableStringify(read);
}

/**
 * Compares the list as it was when the refresh started with what was read since. `isOurs` is true
 * for a recipe that this tab has added, changed or removed since then, or still is changing: it is
 * left out, because the read may be older than that. So must be one that the read may have missed
 * (missedRecipes.ts): every other recipe that is not in it is taken as deleted.
 */
export function diffRecipes(
  before: ReadonlyMap<string, ListedRecipe>,
  read: LoadResult,
  isOurs: (id: string) => boolean
): RecipeListDiff {
  const changed = new Map<string, Recipe>();
  const added: Recipe[] = [];
  const removed = new Set([...before.keys()].filter((id) => !isOurs(id)));
  for (const recipe of read.recipes) {
    removed.delete(recipe.id);
    if (isOurs(recipe.id)) continue;
    const listed = before.get(recipe.id);
    if (!listed) added.push(recipe);
    else if (!isSame(listed, recipe, read.etags.get(recipe.id))) changed.set(recipe.id, recipe);
  }
  return { changed, removed, added };
}

/** The list with the differences applied; what this tab did meanwhile stays. */
export function withDiff(list: readonly Recipe[], { changed, removed, added }: RecipeListDiff): Recipe[] {
  const listed = new Set(list.map(({ id }) => id));
  return [
    ...list.filter(({ id }) => !removed.has(id)).map((recipe) => changed.get(recipe.id) ?? recipe),
    ...added.filter(({ id }) => !listed.has(id)),
  ];
}
