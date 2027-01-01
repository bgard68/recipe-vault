const PUBLIC_RECIPE_ID = /^seed-pub-[0-9a-f]{16}$/;

/** Whether this is the id of a public recipe, and so of every copy of it. No built-in sample has one. */
export function isPublicRecipeId(value: unknown): value is string {
  return typeof value === 'string' && PUBLIC_RECIPE_ID.test(value);
}
