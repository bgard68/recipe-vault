import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Ingredient } from '../types/recipe';
import { ingredientForCooking } from '../utils/cookingAmounts';
import { occurrenceKeys } from '../utils/listKeys';

interface IngredientChecklistProps {
  recipeId: string;
  ingredients: Ingredient[];
  /** The servings the recipe was written for. */
  recipeServings: number;
  /** The servings the user is cooking for; amounts are scaled from the recipe's servings. */
  servings: number;
  onResetServings: () => void;
}

/** The recipe view's ingredient list: amounts scaled to the chosen servings, each row tickable. */
export function IngredientChecklist({
  recipeId,
  ingredients,
  recipeServings,
  servings,
  onResetServings,
}: IngredientChecklistProps) {
  // Ticks are kept by row key, not by the stored ingredient id: ids are not guaranteed unique,
  // and keying by them ticked every row that shared one (and gave React duplicate keys).
  const [checked, setChecked] = useState<Set<string>>(new Set());
  useEffect(() => {
    setChecked(new Set());
  }, [recipeId, recipeServings]);

  const scaleFactor = recipeServings > 0 ? servings / recipeServings : 1;
  const rowKeys = occurrenceKeys(ingredients.map((ing) => ing.id));

  const toggle = (rowKey: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const headingRef = useRef<HTMLHeadingElement>(null);
  const reset = () => {
    onResetServings();
    // The button goes away, and focus with it.
    headingRef.current?.focus();
  };

  return (
    <section className="detail-section">
      <div className="section-heading">
        <h3 ref={headingRef} tabIndex={-1}>
          Ingredients
        </h3>
        {scaleFactor !== 1 && (
          <button type="button" className="text-link no-print" onClick={reset}>
            Reset ({recipeServings} srv)
          </button>
        )}
      </div>
      {ingredients.length === 0 ? (
        <p className="empty-inline">No ingredients listed yet.</p>
      ) : (
        <ul className="ingredient-checklist">
          {ingredients.map((ing, index) => {
            const rowKey = rowKeys[index];
            const isChecked = checked.has(rowKey);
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
                    onChange={() => toggle(rowKey)}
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
