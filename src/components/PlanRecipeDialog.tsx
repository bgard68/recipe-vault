import { useState } from 'react';
import type { MealPlan, UserDocument } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { dayOf, formatDay, userLocale } from '../utils/calendarDays';
import { addEntry, newEntry, PLAN_FULL_MESSAGE, removedNote, servingsText } from '../utils/mealPlan';
import { MealPlanDialog } from './MealPlanDialog';
import { MealPlanEntryForm } from './MealPlanEntryForm';

interface PlanRecipeDialogProps {
  recipe: Recipe;
  /** The servings the recipe is shown for, offered as the start value. */
  servings: number;
  plan: UserDocument<MealPlan>;
  onClose: () => void;
  notify: (message: string) => void;
}

/** Opened from a recipe: plan it for a day. */
export function PlanRecipeDialog({ recipe, servings, plan, onClose, notify }: PlanRecipeDialogProps) {
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (date: string, count: number) => {
    const today = dayOf(new Date());
    const entry = newEntry(recipe, date, count);
    const { added, removed } = addEntry(plan.value, entry, today);
    if (!added) {
      setError(PLAN_FULL_MESSAGE);
      return;
    }
    plan.update((current) => addEntry(current, entry, today).plan);
    const day = formatDay(date, 'withoutYear', userLocale());
    notify(`Planned for ${day}, for ${servingsText(entry.servings)}.${removedNote(removed)}`);
    onClose();
  };

  return (
    <MealPlanDialog title="Add to meal plan" onClose={onClose}>
      <p className="meal-plan-recipe-name">{recipe.title}</p>
      {plan.status === 'loading' && (
        <p className="muted-copy" role="status">
          Loading your meal plan...
        </p>
      )}
      {plan.status === 'failed' && (
        <div className="alert-banner alert-danger meal-plan-problem" role="alert">
          <span>{plan.problem ?? 'Your meal plan could not be loaded.'}</span>
          <button type="button" className="btn btn-secondary" onClick={plan.reload}>
            Try again
          </button>
        </div>
      )}
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      <MealPlanEntryForm
        initialDate={dayOf(new Date())}
        initialServings={servings}
        submitLabel="Add to meal plan"
        disabled={plan.status !== 'ready'}
        onSubmit={handleSubmit}
        onCancel={onClose}
      />
    </MealPlanDialog>
  );
}
