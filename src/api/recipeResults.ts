// What the recipe API calls return, shared by recipesApi.ts and its HTTP and browser-local halves.
import type { Recipe, StorageMode } from '../types/recipe.ts';
import type { VersionedRecipe } from './retriedConflict.ts';

export type { VersionedRecipe };

export interface LoadResult {
  recipes: Recipe[];
  storage: StorageMode;
  /** Recipe id -> version; empty in browser-preview mode and from an API that sends none. */
  etags: Map<string, string>;
}

/** Imported or restored recipes with their versions (see LoadResult.etags). */
export interface VersionedRecipes {
  recipes: Recipe[];
  etags: Map<string, string>;
}

/** The outcome of deleting the parts of a user's data that they chose. */
export interface DeleteAllResult {
  /**
   * How many recipes were deleted; null when the API sent no usable count, or when the request was
   * resent, so the count would cover only the last attempt.
   */
  deletedCount: number | null;
}
