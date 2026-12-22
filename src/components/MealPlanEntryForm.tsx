import { useId, useRef, useState, type FormEvent } from 'react';
import { INITIAL_FOCUS_ATTRIBUTE } from '../hooks/useDialogFocus';
import { dayOf, formatDay, isDay, userLocale } from '../utils/calendarDays';
import { clampServings, dayError, MAX_SERVINGS, parseServings } from '../utils/mealPlan';

interface MealPlanEntryFormProps {
  initialDate: string;
  initialServings: number;
  /** The day the entry already has, which stays allowed however old it is. */
  keptDate?: string;
  submitLabel: string;
  disabled?: boolean;
  onSubmit: (date: string, servings: number) => void;
  onCancel: () => void;
}

/** The day and servings of one planned recipe, for planning it and for changing it. */
export function MealPlanEntryForm({
  initialDate,
  initialServings,
  keptDate,
  submitLabel,
  disabled = false,
  onSubmit,
  onCancel,
}: MealPlanEntryFormProps) {
  const id = useId();
  const [date, setDate] = useState(initialDate);
  const [servings, setServings] = useState(String(clampServings(initialServings)));
  const [errors, setErrors] = useState<{ date: string | null; servings: string | null }>({ date: null, servings: null });
  const dateRef = useRef<HTMLInputElement>(null);
  const servingsRef = useRef<HTMLInputElement>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    // A dialog can be rendered inside the recipe form's or window's tree.
    e.stopPropagation();
    if (disabled) return;
    const wrongDate = dayError(date, dayOf(new Date()), keptDate);
    const count = parseServings(servings);
    setErrors({
      date: wrongDate,
      servings: count === null ? `Servings must be a whole number from 1 to ${MAX_SERVINGS}.` : null,
    });
    if (wrongDate) dateRef.current?.focus();
    else if (count === null) servingsRef.current?.focus();
    else onSubmit(date, count);
  };

  return (
    <form className="meal-plan-form" onSubmit={handleSubmit} noValidate>
      <div className="field">
        <label htmlFor={`${id}-date`}>Day</label>
        <input
          ref={dateRef}
          id={`${id}-date`}
          type="date"
          required
          value={date}
          aria-invalid={errors.date !== null}
          aria-describedby={errors.date ? `${id}-date-error` : `${id}-date-name`}
          onChange={(e) => setDate(e.target.value)}
          {...{ [INITIAL_FOCUS_ATTRIBUTE]: '' }}
        />
        <span id={`${id}-date-name`} className="muted-small">
          {isDay(date) ? formatDay(date, 'full', userLocale()) : 'No day chosen'}
        </span>
        {errors.date && (
          <span id={`${id}-date-error`} className="form-error" role="alert">
            {errors.date}
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-servings`}>Servings</label>
        <input
          ref={servingsRef}
          id={`${id}-servings`}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_SERVINGS}
          step={1}
          required
          value={servings}
          aria-invalid={errors.servings !== null}
          aria-describedby={errors.servings ? `${id}-servings-error` : undefined}
          onChange={(e) => setServings(e.target.value)}
        />
        {errors.servings && (
          <span id={`${id}-servings-error`} className="form-error" role="alert">
            {errors.servings}
          </span>
        )}
      </div>
      <div className="meal-plan-actions">
        <button type="submit" className="btn btn-primary" disabled={disabled}>
          {submitLabel}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
