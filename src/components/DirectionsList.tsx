import { Check } from 'lucide-react';
import { useTicks } from '../hooks/useCookingMemory';
import type { CookingMemory } from '../utils/cookingMemory';
import { servingsText } from '../utils/mealPlan';
import { ChecklistHeading } from './ChecklistHeading';

interface DirectionsListProps {
  recipeId: string;
  /** The recipe's servings: a change (after an edit) clears the ticks, as for ingredients. */
  recipeServings: number;
  /** The servings the user is cooking for. The steps and notes are not scaled to it, and a line says so. */
  servings: number;
  steps: string[];
  notes: string;
  /** Keeps the ticks when the list is closed; without it they go with the list. */
  cookingMemory?: CookingMemory;
}

/** The recipe view's numbered directions, each tickable, followed by the chef's notes. */
export function DirectionsList({
  recipeId,
  recipeServings,
  servings,
  steps,
  notes,
  cookingMemory,
}: DirectionsListProps) {
  const recipe = { id: recipeId, servings: recipeServings };
  const { ticked, toggle, clear } = useTicks('steps', recipe, steps, cookingMemory);

  return (
    <section className="detail-section">
      <ChecklistHeading
        title="Directions"
        actions={ticked.size > 0 ? [{ label: 'Uncheck all', name: 'Uncheck all steps', onClick: clear }] : []}
      />
      {(steps.length > 0 || notes) && servings !== recipeServings && (
        <p className="muted-copy">Any amounts below are for {servingsText(recipeServings)}.</p>
      )}
      {steps.length === 0 ? (
        <p className="empty-inline">No steps added yet.</p>
      ) : (
        <ol className="steps-list">
          {steps.map((step, index) => {
            const isChecked = ticked.has(index);
            return (
              <li key={`${index}-${step.slice(0, 12)}`}>
                <button
                  type="button"
                  className={`step-row ${isChecked ? 'is-checked' : ''}`}
                  aria-pressed={isChecked}
                  onClick={() => toggle(index)}
                >
                  <span className="step-num">
                    {isChecked ? <Check size={14} /> : index + 1}
                  </span>
                  <span className="step-text">{step}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {notes && (
        <div className="notes-box">
          <h4>Chef&apos;s Notes</h4>
          <p>{notes}</p>
        </div>
      )}
    </section>
  );
}
