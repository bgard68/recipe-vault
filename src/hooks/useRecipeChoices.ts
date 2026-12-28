import { useState } from 'react';
import type { Recipe } from '../types/recipe';
import { stepped, stillThere, toggled, type RecipeChoices } from '../utils/shoppingRecipeChoices';

/**
 * The recipes chosen in "Add from recipes", each with its servings. They are kept by the recipe's
 * id, so a search that hides a chosen recipe does not take it out.
 */
export function useRecipeChoices(recipes: Recipe[], recipesReady: boolean) {
  const [choices, setChoices] = useState<RecipeChoices>(() => new Map());

  // A recipe deleted on another device is dropped, and stays so if one with its id comes back. Not
  // while the recipes are loading: none of them is known then, and all would be dropped.
  const known = recipesReady ? stillThere(choices, recipes) : choices;
  if (known !== choices) setChoices(known);

  return {
    choices: known,
    toggle: (recipe: Recipe) => setChoices((now) => toggled(now, recipe)),
    step: (recipeId: string, by: number) => setChoices((now) => stepped(now, recipeId, by)),
  };
}
