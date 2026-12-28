import { useCallback, useId, useMemo, useState } from 'react';
import { INITIAL_FOCUS_ATTRIBUTE } from '../hooks/useDialogFocus';
import { useRecipeChoices } from '../hooks/useRecipeChoices';
import type { ShoppingList } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import type { ShoppingAddition } from '../utils/mealPlan';
import { matchesText } from '../utils/sharedMessages';
import { choiceOutcome, chosenAdditions, pickerProblem, recipesByTitle } from '../utils/shoppingRecipeChoices';
import { DialogFrame } from './DialogFrame';
import { ShoppingRecipeRow } from './ShoppingRecipeRow';

interface ShoppingRecipePickerProps {
  /** The list as it is now: what would fit on it is worked out from this. */
  list: ShoppingList;
  recipes: Recipe[];
  /** False while the recipes are loading or failed to load: none may then be shown as "no recipes". */
  recipesReady: boolean;
  /** The chosen recipes, titles A to Z. The dialog does not close itself. */
  onAdd: (additions: ShoppingAddition[]) => void;
  onClose: () => void;
}

/**
 * Choose several recipes, each for a number of servings, to put their ingredients on the list.
 * In the frame of the meal plan's dialogs, with a footer that stays in view while the recipes scroll.
 */
export function ShoppingRecipePicker({ list, recipes, recipesReady, onAdd, onClose }: ShoppingRecipePickerProps) {
  const searchId = useId();
  const [search, setSearch] = useState('');
  const { choices, toggle, step } = useRecipeChoices(recipes, recipesReady);
  const matches = useMemo(() => recipesByTitle(recipes, search), [recipes, search]);
  const additions = useMemo(() => chosenAdditions(recipes, choices), [recipes, choices]);
  // One trial addition for the sentence and for the button, and none while a search is typed.
  const outcome = useMemo(() => choiceOutcome(list, additions), [list, additions]);
  const problem = pickerProblem(list, recipes, recipesReady);
  const searching = problem === null && search !== '';
  const emptySearch = useCallback(() => setSearch(''), []);

  const footer = (
    <div className="modal-footer shopping-pick-footer">
      <p className="shopping-pick-summary" role="status">
        {outcome.summary}
      </p>
      <div className="shopping-pick-buttons">
        <button
          type="button"
          className="btn btn-primary"
          disabled={problem !== null || !outcome.canAdd}
          onClick={() => onAdd(additions)}
        >
          Add to list
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );

  return (
    <DialogFrame
      title="Add ingredients from recipes"
      onClose={onClose}
      // Escape empties a search before it closes.
      onEscape={searching ? emptySearch : onClose}
      // A click outside must not throw away what was chosen: that takes Cancel, Close or Escape.
      onOutsideClick={() => {
        if (choices.size === 0) onClose();
      }}
      backdropClassName="no-print"
      panelClassName="shopping-pick"
      footer={footer}
    >
      <p className="muted-copy">
        Choose the recipes to shop for. Adding a recipe that is already on your list adds its ingredients again.
      </p>
      {problem === null && (
        <div className="field">
          <label htmlFor={searchId}>Search your recipes</label>
          <input
            id={searchId}
            type="search"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            {...{ [INITIAL_FOCUS_ATTRIBUTE]: '' }}
          />
        </div>
      )}
      {/* The same element for each text, so that a screen reader is told when the recipes arrive. */}
      <p className={problem === null ? 'muted-copy' : undefined} role="status">
        {problem ?? matchesText(matches.length)}
      </p>
      {problem === null && (
        <ul className="shopping-recipes" aria-label="Recipes">
          {matches.map((recipe) => (
            <ShoppingRecipeRow
              key={recipe.id}
              recipe={recipe}
              servings={choices.get(recipe.id)}
              onToggle={() => toggle(recipe)}
              onStep={(by) => step(recipe.id, by)}
            />
          ))}
        </ul>
      )}
    </DialogFrame>
  );
}
