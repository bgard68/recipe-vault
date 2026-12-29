import type { ShoppingAddition } from './mealPlan';

// Without the limit: it counts the stored items, of which the list shows several as one row.
const LIST_IS_FULL = 'list is full. Clear the checked items or delete some to make room.';

export const LIST_NOT_LOADED_MESSAGE = 'Your shopping list could not be loaded. Open Shopping list to try again.';

const leaveAgain = (isDemo: boolean) => (isDemo ? 'Leave the demo again' : 'Sign out again');

/** Told instead of signing out. `names`: the documents with a change that is not saved. */
export function unsavedMessage(names: string[], isDemo: boolean): string {
  const [changes, are, them] = names.length === 1 ? ['change', 'is', 'it'] : ['changes', 'are', 'them'];
  const documents = names.map((name) => `the ${name}`).join(' and ');
  return `Your last ${changes} to ${documents} ${are} not saved yet. ${leaveAgain(isDemo)} to leave without ${them}.`;
}

/** Told instead of signing out when `notice` came up while a change was being saved. */
export const droppedMessage = (notice: string, isDemo: boolean): string => `${notice} ${leaveAgain(isDemo)} to leave.`;

/** Ingredients, merged ones included; `leftOut` are those over the list's limit. */
export interface AddedCount {
  added: number;
  leftOut: number;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const recipeCount = (additions: ShoppingAddition[]) => new Set(additions.map(({ recipe }) => recipe.id)).size;

/** False when there is nothing to put on the list, so that it need not be loaded. */
export const hasIngredients = (additions: ShoppingAddition[]): boolean =>
  additions.some(({ recipe }) => recipe.ingredients.some(({ item }) => item.trim() !== ''));

/** What the ingredients are for: " for 6 servings", or " from 3 recipes" when there are several. */
function origin(all: ShoppingAddition[]): string {
  // Nothing came from a recipe without ingredients.
  const additions = all.filter((addition) => hasIngredients([addition]));
  const recipes = recipeCount(additions);
  if (recipes > 1) return ` from ${count(recipes, 'recipe')}`;
  // The same recipe planned twice in a week is one recipe, for the servings of both.
  const servings = Math.round(additions.reduce((sum, { recipe, factor }) => sum + recipe.servings * factor, 0));
  // A recipe saved without servings is added as it is, for no number that could be named.
  return servings > 0 ? ` for ${count(servings, 'serving')}` : '';
}

/** What adding recipes to the shopping list did. */
export function addedMessage(additions: ShoppingAddition[], { added, leftOut }: AddedCount): string {
  if (added === 0 && leftOut === 0) {
    return `${recipeCount(additions) > 1 ? 'These recipes have' : 'This recipe has'} no ingredients to add.`;
  }
  if (added === 0) return `Nothing was added. Your shopping ${LIST_IS_FULL}`;
  const done = `Added ${count(added, 'ingredient')}${origin(additions)} to your shopping list.`;
  if (leftOut === 0) return done;
  return `${done} ${leftOut} ${leftOut === 1 ? 'was' : 'were'} left out because the ${LIST_IS_FULL}`;
}
