import { Minus, Plus } from 'lucide-react';
import { useId } from 'react';
import type { Recipe } from '../types/recipe';
import { servingsText } from '../utils/mealPlan';
import { canChoose } from '../utils/shoppingRecipeChoices';

interface ShoppingRecipeRowProps {
  recipe: Recipe;
  /** The servings to shop for; undefined while the recipe is not chosen. */
  servings: number | undefined;
  onToggle: () => void;
  onStep: (by: number) => void;
}

/** What stands at the right of the title, or nothing where there is nothing true to say there. */
function noteOf(recipe: Recipe, chosen: boolean): string | null {
  if (!canChoose(recipe)) return 'No ingredients';
  // A recipe saved without servings serves no number that could be named, and cannot be scaled.
  if (recipe.servings <= 0) return chosen ? 'Amounts as written' : null;
  // The servings of a chosen recipe are in the group beside it, where they can be changed.
  return chosen ? null : `Serves ${recipe.servings}`;
}

/** One recipe to choose: the whole row is its checkbox, and a chosen one says for how many. */
export function ShoppingRecipeRow({ recipe, servings, onToggle, onStep }: ShoppingRecipeRowProps) {
  const id = useId();
  const chosen = servings !== undefined;
  const note = noteOf(recipe, chosen);

  return (
    <li className={`shopping-recipe${chosen ? ' is-chosen' : ''}`}>
      <label className="shopping-recipe-label">
        {/* Named by the title alone, so the name does not change when the recipe is chosen; the note is its description. */}
        <input
          type="checkbox"
          checked={chosen}
          disabled={!canChoose(recipe)}
          onChange={onToggle}
          aria-labelledby={`${id}-title`}
          aria-describedby={note ? `${id}-note` : undefined}
        />
        <span id={`${id}-title`} className="shopping-recipe-title">
          {recipe.title}
        </span>
        {/* The space is for the row read as text: "Soup Serves 4", not "SoupServes 4". */}
        {note && ' '}
        {note && (
          <span id={`${id}-note`} className="muted-small">
            {note}
          </span>
        )}
      </label>
      {/* Outside the label: a press on a button must not also take the recipe out. */}
      {chosen && recipe.servings > 0 && (
        <div className="scaler-controls shopping-recipe-servings" role="group" aria-label={`Servings for ${recipe.title}`}>
          <button type="button" className="scaler-btn" aria-label="Decrease servings" onClick={() => onStep(-1)}>
            <Minus size={16} aria-hidden="true" />
          </button>
          <strong aria-live="polite">{servingsText(servings)}</strong>
          <button type="button" className="scaler-btn" aria-label="Increase servings" onClick={() => onStep(1)}>
            <Plus size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </li>
  );
}
