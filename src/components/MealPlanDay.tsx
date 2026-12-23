import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import type { MissingState } from '../hooks/useMissingRecipes';
import type { MealPlanEntry } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { formatDay } from '../utils/calendarDays';
import { servingsText } from '../utils/mealPlan';

/** Marks the controls that take focus when the one that was used is gone from the page. */
export const addButtonId = (date: string) => `meal-plan-add-${date}`;
export const changeButtonId = (entryId: string) => `meal-plan-change-${entryId}`;

interface MealPlanDayProps {
  date: string;
  isToday: boolean;
  locale: string | undefined;
  entries: MealPlanEntry[];
  recipes: Map<string, Recipe>;
  /** False while the recipes are still loading: one that is missing may not be deleted. */
  recipesReady: boolean;
  /** What is known of a planned recipe that is not in `recipes`. */
  missingState: (recipeId: string) => MissingState;
  onAdd: () => void;
  /** Gets the planned servings, not the recipe's own. */
  onOpen: (recipe: Recipe, servings: number) => void;
  onChange: (entry: MealPlanEntry) => void;
  onRemove: (entry: MealPlanEntry) => void;
}

/** Nothing while the recipe is still being looked for, which is mostly over in a moment. */
function MissingNote({ state }: { state: MissingState }) {
  if (state === 'looking') return null;
  return (
    <span className="meal-entry-deleted">
      {state === 'deleted' ? 'This recipe was deleted.' : 'This recipe could not be loaded.'}
    </span>
  );
}

/** One day of the week and what is planned for it. */
export function MealPlanDay({
  date,
  isToday,
  locale,
  entries,
  recipes,
  recipesReady,
  missingState,
  onAdd,
  onOpen,
  onChange,
  onRemove,
}: MealPlanDayProps) {
  const headingId = useId();
  const dayName = formatDay(date, 'full', locale);

  return (
    <li className={`meal-day ${isToday ? 'is-today' : ''}`} aria-labelledby={headingId}>
      <h3 id={headingId} className="meal-day-heading">
        <span>{formatDay(date, 'weekday', locale)}</span>
        <span className="meal-day-date">{formatDay(date, 'date', locale)}</span>
        {isToday && <span className="current-pill">Today</span>}
      </h3>

      {entries.length > 0 && (
        <ul className="meal-entries">
          {entries.map((entry) => {
            const recipe = recipes.get(entry.recipeId);
            const title = recipe?.title ?? entry.title;
            return (
              <li key={entry.id} className="meal-entry">
                {recipe ? (
                  <button
                    type="button"
                    className="title-link-btn meal-entry-title"
                    onClick={() => onOpen(recipe, entry.servings)}
                  >
                    {title}
                  </button>
                ) : (
                  <span className="meal-entry-title">{title}</span>
                )}
                <span className="muted-small">{servingsText(entry.servings)}</span>
                {!recipe && recipesReady && <MissingNote state={missingState(entry.recipeId)} />}
                <span className="meal-entry-actions">
                  <button
                    type="button"
                    id={changeButtonId(entry.id)}
                    className="icon-btn"
                    aria-label={`Change day or servings of ${title}, ${dayName}`}
                    onClick={() => onChange(entry)}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${title} from ${dayName}`}
                    onClick={() => onRemove(entry)}
                  >
                    <Trash2 size={16} />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <button
        type="button"
        id={addButtonId(date)}
        className="btn btn-ghost small meal-day-add"
        aria-label={`Add a recipe to ${dayName}`}
        onClick={onAdd}
      >
        <Plus size={16} /> Add
      </button>
    </li>
  );
}
