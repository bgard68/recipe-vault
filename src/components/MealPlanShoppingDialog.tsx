import { INITIAL_FOCUS_ATTRIBUTE } from '../hooks/useDialogFocus';
import type { MissingState } from '../hooks/useMissingRecipes';
import type { MealPlanEntry } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { RECIPES_NOT_LOADED_MESSAGE, servingsText } from '../utils/mealPlan';
import { MealPlanDialog } from './MealPlanDialog';

interface MealPlanShoppingDialogProps {
  entries: MealPlanEntry[];
  recipes: Map<string, Recipe>;
  /** False while the recipes are loading or failed to load: a missing one may then not be deleted. */
  recipesReady: boolean;
  /** What is known of a planned recipe that is not in `recipes`. */
  missingState: (recipeId: string) => MissingState;
  /**
   * True when the user chose to add this week since the meal plan was opened. What came of it only
   * the shopping list knows: it can be full, or not loaded yet, and the week can have changed.
   */
  alreadySent: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

const LOOKING_MESSAGE = 'Checking for recipes added in another tab or on another device...';

function LeftOut({ entries, reason }: { entries: MealPlanEntry[]; reason: string }) {
  if (entries.length === 0) return null;
  return (
    <div>
      <p className="meal-plan-list-label">Left out, because {reason}:</p>
      <ul className="meal-plan-summary">
        {entries.map((e) => (
          <li key={e.id}>{e.title}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Asked every time, because adding a week twice doubles its amounts and the plan does not record
 * whether the week was added on an earlier visit or another device.
 */
export function MealPlanShoppingDialog({
  entries,
  recipes,
  recipesReady,
  missingState,
  alreadySent,
  onConfirm,
  onClose,
}: MealPlanShoppingDialogProps) {
  const usable = recipesReady ? entries.filter((e) => recipes.has(e.recipeId)) : [];
  const missing = recipesReady ? entries.filter((e) => !recipes.has(e.recipeId)) : [];
  const inState = (state: MissingState) => missing.filter((e) => missingState(e.recipeId) === state);
  // Added now, the week would go without a recipe that is found a moment later.
  const looking = inState('looking').length > 0;
  const canAdd = usable.length > 0 && !looking;
  const waitingFor = recipesReady ? looking && LOOKING_MESSAGE : RECIPES_NOT_LOADED_MESSAGE;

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
        <div role="status">{waitingFor && <p className="muted-copy">{waitingFor}</p>}</div>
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
      <LeftOut entries={inState('deleted')} reason="the recipe was deleted" />
      <LeftOut entries={inState('failed')} reason="the recipe could not be loaded" />
      <div className="meal-plan-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onConfirm}
          disabled={!canAdd}
          // A disabled button cannot take focus; the dialog itself then does.
          {...(canAdd ? { [INITIAL_FOCUS_ATTRIBUTE]: '' } : {})}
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
