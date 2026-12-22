import { INITIAL_FOCUS_ATTRIBUTE } from '../hooks/useDialogFocus';
import type { MealPlanEntry } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { RECIPES_NOT_LOADED_MESSAGE, servingsText } from '../utils/mealPlan';
import { MealPlanDialog } from './MealPlanDialog';

interface MealPlanShoppingDialogProps {
  entries: MealPlanEntry[];
  recipes: Map<string, Recipe>;
  /** False while the recipes are loading or failed to load: a missing one may then not be deleted. */
  recipesReady: boolean;
  /**
   * True when the user chose to add this week since the meal plan was opened. What came of it only
   * the shopping list knows: it can be full, or not loaded yet, and the week can have changed.
   */
  alreadySent: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Asked every time, because adding a week twice doubles its amounts and the plan does not record
 * whether the week was added on an earlier visit or another device.
 */
export function MealPlanShoppingDialog({
  entries,
  recipes,
  recipesReady,
  alreadySent,
  onConfirm,
  onClose,
}: MealPlanShoppingDialogProps) {
  const usable = recipesReady ? entries.filter((e) => recipes.has(e.recipeId)) : [];
  const deleted = recipesReady ? entries.filter((e) => !recipes.has(e.recipeId)) : [];

  return (
    <MealPlanDialog title="Add this week to the shopping list" onClose={onClose}>
      {alreadySent ? (
        <div className="alert-banner alert-danger">
          <span>
            You already chose to add this week. Any of these ingredients that were added before are added again.
          </span>
        </div>
      ) : (
        <p className="muted-copy">
          If you added this week before, any of these ingredients that were added then are added again.
        </p>
      )}
      <div>
        {/* Always in the page, or a screen reader may miss its text. */}
        <div role="status">{!recipesReady && <p className="muted-copy">{RECIPES_NOT_LOADED_MESSAGE}</p>}</div>
        {recipesReady && (
          <>
            <p className="meal-plan-list-label">The ingredients of:</p>
            <ul className="meal-plan-summary">
              {usable.map((e) => (
                <li key={e.id}>
                  {recipes.get(e.recipeId)?.title ?? e.title}, {servingsText(e.servings)}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {deleted.length > 0 && (
        <div>
          <p className="meal-plan-list-label">Left out, because the recipe was deleted:</p>
          <ul className="meal-plan-summary">
            {deleted.map((e) => (
              <li key={e.id}>{e.title}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="meal-plan-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onConfirm}
          disabled={usable.length === 0}
          {...{ [INITIAL_FOCUS_ATTRIBUTE]: '' }}
        >
          {alreadySent ? 'Add again' : 'Add'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </MealPlanDialog>
  );
}
