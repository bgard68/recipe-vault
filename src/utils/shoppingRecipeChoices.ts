// "Add from recipes" on the shopping list: what the user's choices come to. Nothing of React here,
// so that each part can be tested on its own.
import { KITCHEN_LIMITS, type ShoppingList } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { hasIngredients } from './kitchenMessages';
import { clampServings, RECIPES_NOT_LOADED_MESSAGE, type ShoppingAddition } from './mealPlan';
import { filterAndSortRecipes } from './recipeFilters';
import { LIST_FULL_MESSAGE, NO_RECIPES_MESSAGE } from './sharedMessages';
import { addRecipesToList } from './shoppingList';

/** The servings to shop for, by the id of each chosen recipe. A recipe that is not in it is not chosen. */
export type RecipeChoices = ReadonlyMap<string, number>;

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The recipes the search finds, titles A to Z: the search of the meal plan's picker. */
export const recipesByTitle = (recipes: Recipe[], search = ''): Recipe[] =>
  filterAndSortRecipes(recipes, { search, category: 'All', favoritesOnly: false, sortBy: 'title' });

/** False for a recipe that names no ingredient: there is nothing of it to put on the list. */
export const canChoose = (recipe: Recipe): boolean => hasIngredients([{ recipe, factor: 1 }]);

/**
 * Chooses the recipe, for its own servings, or takes it out again. The servings are those a meal
 * plan can hold (clampServings): a whole number from 1 to 100.
 */
export function toggled(choices: RecipeChoices, recipe: Recipe): RecipeChoices {
  const next = new Map(choices);
  if (!next.delete(recipe.id)) next.set(recipe.id, clampServings(recipe.servings));
  return next;
}

/** One serving more or fewer for a chosen recipe, within the same limits. */
export function stepped(choices: RecipeChoices, recipeId: string, by: number): RecipeChoices {
  const servings = choices.get(recipeId);
  if (servings === undefined) return choices;
  return new Map(choices).set(recipeId, clampServings(servings + by));
}

/** Without the recipes that were deleted, or left without ingredients; the same map when none was. */
export function stillThere(choices: RecipeChoices, recipes: Recipe[]): RecipeChoices {
  const there = new Set(recipes.filter(canChoose).map(({ id }) => id));
  const kept = [...choices].filter(([id]) => there.has(id));
  return kept.length === choices.size ? choices : new Map(kept);
}

/** The chosen recipes, titles A to Z, each with the factor for its amounts. */
export function chosenAdditions(recipes: Recipe[], choices: RecipeChoices): ShoppingAddition[] {
  return recipesByTitle(recipes).flatMap((recipe) => {
    const servings = choices.get(recipe.id);
    if (servings === undefined || !canChoose(recipe)) return [];
    // A recipe with no servings cannot be scaled; its amounts are used as they are.
    return [{ recipe, factor: recipe.servings > 0 ? servings / recipe.servings : 1 }];
  });
}

const isFull = (list: ShoppingList): boolean => list.items.length >= KITCHEN_LIMITS.shoppingItems;

/** Why no recipe can be chosen now, or null. */
export function pickerProblem(list: ShoppingList, recipes: Recipe[], recipesReady: boolean): string | null {
  if (!recipesReady) return RECIPES_NOT_LOADED_MESSAGE;
  if (recipes.length === 0) return NO_RECIPES_MESSAGE;
  return isFull(list) ? LIST_FULL_MESSAGE : null;
}

/**
 * Stands for an addition that is never stored. No stored line can have it in its id: those of real
 * additions are made with makeId().
 */
const DRY_RUN_ID = 'recipe-picker-dry-run';

/** What adding the chosen recipes would do to the list as it is now. */
export interface ChoiceOutcome {
  /** In words, for beside the buttons. */
  summary: string;
  /** False when nothing is chosen, or the list has no room for any of it: there is nothing to add then. */
  canAdd: boolean;
}

/** Why not all of it fits, when some of it does. */
function someFit(list: ShoppingList, added: number): string {
  const fit = `Only ${added} ${added === 1 ? 'fits' : 'fit'}`;
  // A list with no lines is not almost full, and has nothing to clear: more was chosen than one holds.
  if (list.items.length === 0) return `${fit} on one list.`;
  return `${fit}, because the list is almost full. Clear the checked items or delete some to make room.`;
}

/**
 * Worked out by adding them to a copy, once for both answers, so that neither can be anything else
 * than the addition itself will do.
 */
export function choiceOutcome(list: ShoppingList, additions: ShoppingAddition[]): ChoiceOutcome {
  if (additions.length === 0) return { summary: 'No recipes chosen.', canAdd: false };
  const { added, leftOut } = addRecipesToList(list, additions, DRY_RUN_ID);
  const chosen = `${count(additions.length, 'recipe')} chosen, ${count(added + leftOut, 'ingredient')}.`;
  if (leftOut === 0) return { summary: chosen, canAdd: added > 0 };
  // None fits only on a full list, which is said as the dialog says it: not "Only 0 fit".
  if (added === 0) return { summary: `${chosen} ${LIST_FULL_MESSAGE}`, canAdd: false };
  return { summary: `${chosen} ${someFit(list, added)}`, canAdd: true };
}
