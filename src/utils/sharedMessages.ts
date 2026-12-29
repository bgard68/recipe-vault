// What more than one window says in the same words. Each is here once, so that it cannot come to
// read differently in one of them.

/** In "Add a recipe" of the meal plan and in "Add from recipes" of the shopping list. */
export const NO_RECIPES_MESSAGE = 'You have no recipes yet. Add one under Recipes first.';

/** Under the box to add an item, and in "Add from recipes". */
export const LIST_FULL_MESSAGE = 'The list is full. Clear the checked items or delete some first.';

/** What is said under the search of the user's recipes, in both of those dialogs. */
export function matchesText(found: number): string {
  if (found === 0) return 'No recipes match your search.';
  return found === 1 ? '1 recipe' : `${found} recipes`;
}
