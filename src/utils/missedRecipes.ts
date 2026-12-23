import { RECIPE_PAGE_SIZE } from '../api/recipeListPages';
import type { LoadResult, VersionedRecipe } from '../api/recipesApi';
import { isAlreadyGone, reportError } from './errors';

/** Each check is a request, so a refresh makes no more than this. */
export const MAX_MISSED_CHECKS = 10;

/** A list read, and the recipes it leaves in doubt: neither found nor known to be deleted. */
export interface CheckedRead {
  read: LoadResult;
  unknown: ReadonlySet<string>;
}

/**
 * Whether the read may have missed a recipe: of a list of several pages, one that is edited on
 * another device during the read moves to a page that was read already (recipeListPages.ts). The
 * number of pages is not reported, but a shorter read than one full page was a single page, so
 * what is not in it is deleted, however much that is.
 */
export const mayMissRecipes = (read: LoadResult): boolean => read.recipes.length >= RECIPE_PAGE_SIZE;

/** Asks for each missing recipe by itself. Only a 404 means that it was deleted. */
export async function checkMissedRecipes(
  read: LoadResult,
  missing: readonly string[],
  getRecipe: (id: string) => Promise<VersionedRecipe>
): Promise<CheckedRead> {
  const unknown = new Set(missing.slice(MAX_MISSED_CHECKS));
  const found: VersionedRecipe[] = [];
  await Promise.all(
    missing.slice(0, MAX_MISSED_CHECKS).map(async (id) => {
      try {
        found.push(await getRecipe(id));
      } catch (err) {
        if (isAlreadyGone(err)) return;
        // Not known to be deleted, so it stays on the list as it is; the next refresh asks again.
        reportError('Check a recipe missing from the list', err);
        unknown.add(id);
      }
    })
  );
  const etags = new Map(read.etags);
  for (const { recipe, etag } of found) if (etag) etags.set(recipe.id, etag);
  return { read: { ...read, recipes: [...read.recipes, ...found.map(({ recipe }) => recipe)], etags }, unknown };
}
