import { useId, useMemo, useState } from 'react';
import { INITIAL_FOCUS_ATTRIBUTE } from '../hooks/useDialogFocus';
import type { Recipe } from '../types/recipe';
import { RECIPES_NOT_LOADED_MESSAGE } from '../utils/mealPlan';
import { filterAndSortRecipes } from '../utils/recipeFilters';
import { matchesText, NO_RECIPES_MESSAGE } from '../utils/sharedMessages';
import { MealPlanDialog } from './MealPlanDialog';

interface MealPlanPickerProps {
  /** The day to plan for, as shown to the user. */
  dayName: string;
  recipes: Recipe[];
  /** False while the recipes are loading or failed to load: none may then be shown as "no recipes". */
  recipesReady: boolean;
  onPick: (recipe: Recipe) => void;
  onClose: () => void;
}

/** Choose one of the user's recipes for a day. The search works as the recipe list's does. */
export function MealPlanPicker({ dayName, recipes, recipesReady, onPick, onClose }: MealPlanPickerProps) {
  const id = useId();
  const [search, setSearch] = useState('');
  const matches = useMemo(
    () => filterAndSortRecipes(recipes, { search, category: 'All', favoritesOnly: false, sortBy: 'title' }),
    [recipes, search]
  );
  const canChoose = recipesReady && recipes.length > 0;
  const whyNot = recipesReady ? NO_RECIPES_MESSAGE : RECIPES_NOT_LOADED_MESSAGE;

  return (
    <MealPlanDialog title="Add a recipe" onClose={onClose}>
      <p className="muted-copy">For {dayName}.</p>
      {canChoose && (
        <div className="field">
          <label htmlFor={id}>Search your recipes</label>
          <input
            id={id}
            type="search"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            {...{ [INITIAL_FOCUS_ATTRIBUTE]: '' }}
          />
        </div>
      )}
      {/* The same element for each text, so that a screen reader is told when the recipes arrive. */}
      <p className={canChoose ? 'muted-copy' : undefined} role="status">
        {canChoose ? matchesText(matches.length) : whyNot}
      </p>
      {canChoose && (
        <ul className="meal-plan-choices">
          {matches.map((recipe) => (
            <li key={recipe.id}>
              <button type="button" className="meal-plan-choice" onClick={() => onPick(recipe)}>
                <span>{recipe.title}</span>
                {/* A recipe saved without servings serves no number that could be named. */}
                {recipe.servings > 0 && <span className="muted-small">Serves {recipe.servings}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </MealPlanDialog>
  );
}
