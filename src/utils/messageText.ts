// The plain text of a shopping list, a recipe or a planned week, for the device's share menu (deviceShare.ts).
import type { MealPlanEntry, ShoppingList } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { formatDay } from './calendarDays';
import { ingredientForCooking, notScaledNote } from './cookingAmounts';
import { servingsText } from './mealPlan';
import { listAsText } from './shoppingList';

const oneLine = (text: string) => text.trim().split(/\s+/).join(' ');
const blocks = (parts: string[]) => parts.filter(Boolean).join('\n\n');

export const shoppingListMessage = (list: ShoppingList): string => blocks(['Shopping list', listAsText(list)]);

/**
 * The recipe for these servings, with the amounts its window shows. The chef's notes and the rating are the
 * user's own and stay out, as they do of a shared link.
 */
export function recipeMessage(recipe: Recipe, servings: number): string {
  const factor = recipe.servings > 0 ? servings / recipe.servings : 1;
  const ingredients = recipe.ingredients.map((ingredient) => {
    const shown = ingredientForCooking(ingredient, factor);
    const note = notScaledNote(ingredient, shown);
    return `- ${oneLine([shown.amount, shown.unit, shown.item, note && `(${note})`].join(' '))}`;
  });
  const heading = [oneLine(recipe.title), servingsText(servings)];
  if (factor !== 1) {
    const scaled = `Amounts are scaled from ${servingsText(recipe.servings)}.`;
    heading.push(recipe.steps.length > 0 ? `${scaled} Times and amounts in the directions are not.` : scaled);
  }
  return blocks([
    heading.join('\n'),
    ingredients.length > 0 ? ['Ingredients', ...ingredients].join('\n') : '',
    recipe.steps.length > 0
      ? ['Directions', ...recipe.steps.map((step, index) => `${index + 1}. ${oneLine(step)}`)].join('\n')
      : '',
  ]);
}

/** What is planned in the week, day by day; a day with nothing planned is left out. */
export function weekMessage(
  week: string[],
  entries: MealPlanEntry[],
  titleOf: (entry: MealPlanEntry) => string,
  locale: string | undefined
): string {
  const dayName = (date: string) => formatDay(date, 'withoutYear', locale);
  const days = week.map((date) => {
    const planned = entries.filter((entry) => entry.date === date);
    if (planned.length === 0) return '';
    const lines = planned.map((entry) => `- ${oneLine(titleOf(entry))}, ${servingsText(entry.servings)}`);
    return [dayName(date), ...lines].join('\n');
  });
  return blocks([`Meal plan: ${dayName(week[0])} to ${dayName(week[week.length - 1])}`, ...days]);
}
