/**
 * The API's limits for a recipe, as in server/src/RecipeVault.Domain/Recipes/RecipeRules.cs.
 * test/parsePastedRecipe.test.mjs reads that file and fails when a number here differs.
 * Lengths are UTF-16 code units, as both JavaScript and .NET count them.
 */
export const RECIPE_LIMITS = {
  MaxTags: 12,
  MaxUrlLength: 2048,
  MaxTitleLength: 200,
  MaxDescriptionLength: 2000,
  MaxNotesLength: 100 * 1024,
  MaxTagLength: 50,
  MaxStepLength: 2000,
  MaxSteps: 100,
  MaxIngredients: 200,
  MaxIngredientFieldLength: 300,
  PrepTime: { min: 0, max: 1440 },
  CookTime: { min: 0, max: 2880 },
  Servings: { min: 1, max: 100 },
} as const;

/** The API refuses a larger create request (RecipeEndpoints.MaxRecipeBodyBytes). */
export const MAX_SAVE_BYTES = 64 * 1024;

/** What a paste may cost to read. Checked before the work each one bounds. */
export const PASTE_LIMITS = {
  /** UTF-8 bytes of the whole paste. */
  inputBytes: 2 * 1024 * 1024,
  /** JSON-LD script blocks read from a page's source. */
  scriptBlocks: 50,
  /** Levels of arrays and objects in JSON. */
  jsonDepth: 64,
  /** JSON values looked at, over all blocks. */
  jsonNodes: 50_000,
  /** Lines of plain text read. */
  textLines: 20_000,
  /** Keywords looked at to fill the tags. */
  keywords: 1_000,
  /** A longer description is the author's story, not a summary, and is not imported. */
  descriptionLength: 500,
  /** A shorter line under the title is a byline or a remark, not a description. */
  shortestDescription: 25,
} as const;
