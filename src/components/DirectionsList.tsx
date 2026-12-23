import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';

interface DirectionsListProps {
  recipeId: string;
  /** The recipe's servings: a change (after an edit) clears the ticks, as for ingredients. */
  recipeServings: number;
  steps: string[];
  notes: string;
}

/** The recipe view's numbered directions, each tickable, followed by the chef's notes. */
export function DirectionsList({ recipeId, recipeServings, steps, notes }: DirectionsListProps) {
  const [checked, setChecked] = useState<Set<number>>(new Set());
  useEffect(() => {
    setChecked(new Set());
  }, [recipeId, recipeServings]);

  const toggle = (idx: number) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <section className="detail-section">
      <h3>Directions</h3>
      {steps.length === 0 ? (
        <p className="empty-inline">No steps added yet.</p>
      ) : (
        <ol className="steps-list">
          {steps.map((step, index) => {
            const isChecked = checked.has(index);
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
