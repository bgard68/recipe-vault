import type { Recipe } from './recipe';

/** What names a deleted recipe that can be put back. The answer to a delete holds no more than this. */
export interface DeletedRecipe {
  /** Opaque: 'deleted-' and 64 hex characters from the API, something else in the demo. */
  deletedId: string;
  /** The ID the recipe had. */
  recipeId: string;
}

/** The same with what a person knows it by. */
export interface TitledDeletedRecipe extends DeletedRecipe {
  title: string;
}

/** One line of Recently deleted. */
export interface DeletedRecipeEntry extends TitledDeletedRecipe {
  /** A date that can be parsed. */
  deletedAt: string;
  /** 1 to 30, by the clock of the API: that of the device may be wrong. */
  daysLeft: number;
}

export interface DeletedRecipeList {
  /** Newest first. */
  recipes: DeletedRecipeEntry[];
  /** The next recipe that is deleted pushes the oldest one out. */
  full: boolean;
}

/** A recipe that was put back. */
export interface RestoredRecipe {
  recipe: Recipe;
  etag: string | null;
  /** Its old ID was taken, so it is beside the recipe that has it now. */
  newId: boolean;
}

/** The limit that stands in the way of putting a recipe back: of recipes, of storage, or of photos. */
export type RestoreLimit = 'recipes' | 'storage' | 'photos';

/**
 * Puts a recipe back, on screen too (useRecipeMutations' `handleRestore`, for the Undo bar and for Recently
 * deleted). Null when the session ended meanwhile: say nothing then. Otherwise it rejects with what went
 * wrong, a 404 ApiError when it is not there any more; the caller logs it and tells the user.
 */
export type RestoreDeleted = (deleted: DeletedRecipe) => Promise<RestoredRecipe | null>;
