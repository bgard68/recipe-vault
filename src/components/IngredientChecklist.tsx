import { Check } from 'lucide-react';
import { useTicks } from '../hooks/useCookingMemory';
import type { Ingredient } from '../types/recipe';
import { ingredientForCooking } from '../utils/cookingAmounts';
import type { CookingMemory } from '../utils/cookingMemory';
import { occurrenceKeys } from '../utils/listKeys';
import { ChecklistHeading, type HeadingAction } from './ChecklistHeading';

interface IngredientChecklistProps {
  recipeId: string;
  ingredients: Ingredient[];
  /** The servings the recipe was written for. */
  recipeServings: number;
  /** The servings the user is cooking for; amounts are scaled from the recipe's servings. */
  servings: number;
  onResetServings: () => void;
  /** Keeps the ticks when the list is closed; without it they go with the list. */
  cookingMemory?: CookingMemory;
}

/** The recipe view's ingredient list: amounts scaled to the chosen servings, each row tickable. */
export function IngredientChecklist({
  recipeId,
  ingredients,
  recipeServings,
  servings,
  onResetServings,
  cookingMemory,
}: IngredientChecklistProps) {
  // A tick belongs to what the row says, not to the stored ingredient id: ids are not guaranteed
  // unique, and an edit can put another ingredient under the same one.
  const { ticked, toggle, clear } = useTicks(
    'ingredients',
    { id: recipeId, servings: recipeServings },
    ingredients.map(({ amount, unit, item }) => JSON.stringify([amount, unit, item])),
    cookingMemory
  );

  const scaleFactor = recipeServings > 0 ? servings / recipeServings : 1;
  const rowKeys = occurrenceKeys(ingredients.map((ing) => ing.id));

  const actions: HeadingAction[] = [];
  if (scaleFactor !== 1) {
    actions.push({ label: 'Reset servings', name: `Reset servings to ${recipeServings}`, onClick: onResetServings });
  }
  if (ticked.size > 0) actions.push({ label: 'Uncheck all', name: 'Uncheck all ingredients', onClick: clear });

  return (
    <section className="detail-section">
      <ChecklistHeading title="Ingredients" actions={actions} />
      {ingredients.length === 0 ? (
        <p className="empty-inline">No ingredients listed yet.</p>
      ) : (
        <ul className="ingredient-checklist">
          {ingredients.map((ing, index) => {
            const rowKey = rowKeys[index];
            const isChecked = ticked.has(index);
            const { amount, unit, item, unscaled } = ingredientForCooking(ing, scaleFactor);
            // The unit too: a third of 1 tbsp is 1 tsp.
            const scaledPart = amount !== ing.amount.trim() || unit !== ing.unit.trim();
            return (
              <li key={rowKey}>
                <label className={`check-item ${isChecked ? 'is-checked' : ''}`}>
                  <input
                    name="ingredientDone"
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggle(index)}
                  />
                  <span className="custom-checkbox">{isChecked && <Check size={12} />}</span>
                  <span>
                    {(amount || unit) && (
                      <strong className="ing-measure">
                        {[amount, unit].filter(Boolean).join(' ')}{' '}
                      </strong>
                    )}
                    {item}
                    {unscaled && <em> ({scaledPart ? 'other amounts not scaled' : 'not scaled'})</em>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
