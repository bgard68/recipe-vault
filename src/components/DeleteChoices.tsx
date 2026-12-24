import { useEffect, useRef } from 'react';
import '../deleteData.css';
import { INITIAL_FOCUS_ATTRIBUTE } from '../hooks/useDialogFocus';
import { DATA_PARTS, togglePart, type DataPart, type PartCounts } from '../utils/deleteParts';

interface DeleteChoicesProps {
  chosen: readonly DataPart[];
  onChange: (chosen: readonly DataPart[]) => void;
  counts: PartCounts;
  disabled: boolean;
  isDemo: boolean;
}

const LABELS: Record<DataPart, string> = { recipes: 'Recipes', mealPlan: 'Meal plan', shoppingList: 'Shopping list' };

function explanation(part: DataPart, isDemo: boolean): string {
  switch (part) {
    case 'recipes':
      return isDemo
        ? 'Every demo recipe, including the samples. If you keep the meal plan or shopping list, it still shows the recipe names.'
        : 'Every recipe, including the samples. Links you have shared stop working. If you keep your meal plan or shopping list, it still shows the recipe names.';
    case 'mealPlan':
      return 'Every planned meal. Your recipes stay unless you choose them too.';
    case 'shoppingList':
      return 'Every item, checked or not.';
  }
}

/** The checkboxes of the delete-my-data dialog: everything, or any of its three parts. */
export function DeleteChoices({ chosen, onChange, counts, disabled, isDemo }: DeleteChoicesProps) {
  const everything = useRef<HTMLInputElement>(null);
  const all = chosen.length === DATA_PARTS.length;

  // After every render: React has no attribute for it, and a click clears it in the browser.
  useEffect(() => {
    if (everything.current) everything.current.indeterminate = chosen.length > 0 && !all;
  });

  return (
    <fieldset className="delete-choices" disabled={disabled}>
      <legend>Choose what to delete</legend>
      <label className="checkbox-inline">
        <input
          ref={everything}
          type="checkbox"
          name="deleteEverything"
          checked={all}
          onChange={() => onChange(all ? [] : DATA_PARTS)}
          aria-describedby="delete-everything-help"
          {...{ [INITIAL_FOCUS_ATTRIBUTE]: true }}
        />
        <strong>Everything</strong>
      </label>
      <p id="delete-everything-help" className="muted-copy">
        Recipes, meal plan and shopping list.
      </p>
      <div className="delete-choices-parts">
        {DATA_PARTS.map((part) => (
          <div key={part}>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                name={`delete-${part}`}
                checked={chosen.includes(part)}
                onChange={() => onChange(togglePart(chosen, part))}
                aria-describedby={`delete-${part}-help`}
              />
              <span>
                <strong>{LABELS[part]}</strong>
                {counts[part] !== undefined && ` (${counts[part]})`}
              </span>
            </label>
            <p id={`delete-${part}-help`} className="muted-copy">
              {explanation(part, isDemo)}
            </p>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
