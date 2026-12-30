import { CalendarDays, ChevronLeft, ChevronRight, RotateCcw, Send, ShoppingCart } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { MissingRecipes } from '../hooks/useMissingRecipes';
import '../mealPlan.css';
import type { MealPlan, MealPlanEntry, UserDocument } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { addDays, dayOf, firstDayOfWeek, formatDay, msUntilTomorrow, userLocale, weekOf } from '../utils/calendarDays';
import { deviceSender } from '../utils/deviceShare';
import {
  addEntry,
  changeEntry,
  newEntry,
  PLAN_FULL_MESSAGE,
  removedNote,
  removeEntry,
  servingsText,
  shoppingAdditions,
  type ShoppingAddition,
} from '../utils/mealPlan';
import { weekMessage } from '../utils/messageText';
import { addButtonId, changeButtonId, MealPlanDay } from './MealPlanDay';
import { MealPlanDialog } from './MealPlanDialog';
import { MealPlanEntryForm } from './MealPlanEntryForm';
import { MealPlanPicker } from './MealPlanPicker';
import { MealPlanShoppingDialog } from './MealPlanShoppingDialog';

interface MealPlanViewProps {
  plan: UserDocument<MealPlan>;
  recipes: Recipe[];
  /**
   * False while the recipes are loading or failed to load, so that planned recipes are not called
   * deleted, nor the user said to have no recipes, only because the list is not here yet.
   */
  recipesReady: boolean;
  /** Looks for planned recipes that are not in `recipes`. Without it, those are called deleted. */
  missing?: MissingRecipes;
  /** Gets the planned servings, not the recipe's own. */
  onOpenRecipe: (recipe: Recipe, servings: number) => void;
  /** What came of it is for the caller to say: only the shopping list knows. */
  onAddToShoppingList: (additions: ShoppingAddition[]) => void;
  notify: (message: string) => void;
}

/** `entry` is the planned recipe as it was when the dialog opened; the plan can have changed since. */
type OpenDialog = { kind: 'add'; date: string } | { kind: 'change'; entry: MealPlanEntry } | { kind: 'shopping' };

type Announcement = { count: number; text: string; entryId?: string };

const ALL_DELETED: MissingRecipes = { stateOf: () => 'deleted', look: () => undefined };

const SHOPPING_BUTTON_ID = 'meal-plan-shopping';
const THIS_WEEK_BUTTON_ID = 'meal-plan-this-week';

/** Where focus goes when the dialog closes: the button that opened it, or the nearest one left. */
function focusTargets(dialog: OpenDialog): string[] {
  switch (dialog.kind) {
    case 'add':
      return [addButtonId(dialog.date), THIS_WEEK_BUTTON_ID];
    case 'change':
      return [changeButtonId(dialog.entry.id), addButtonId(dialog.entry.date), THIS_WEEK_BUTTON_ID];
    case 'shopping':
      return [SHOPPING_BUTTON_ID, THIS_WEEK_BUTTON_ID];
  }
}

/** The user's calendar day, kept right with the page left open. */
function useToday(): string {
  const [today, setToday] = useState(() => dayOf(new Date()));
  useEffect(() => {
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(dayOf(now));
      timer = window.setTimeout(check, msUntilTomorrow(now));
    };
    check();
    // Timers stand still while a computer sleeps, and a traveller's time zone changes.
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  return today;
}

/**
 * Moves focus to the first of these buttons that is there and enabled, once the change that asked
 * for it is on the page. A dialog returns focus to its opener by itself, but that can be gone by
 * then, and in Safari there is none: it does not focus a button on a mouse click.
 */
function useFocusAfterChange(): (ids: string[]) => void {
  const [targets, setTargets] = useState<string[]>([]);
  useEffect(() => {
    const buttons = targets.map((id) => document.getElementById(id));
    buttons.find((b) => b instanceof HTMLButtonElement && !b.disabled)?.focus();
  }, [targets]);
  return setTargets;
}

/** The meal plan, one week at a time. */
export function MealPlanView({
  plan,
  recipes,
  recipesReady,
  missing = ALL_DELETED,
  onOpenRecipe,
  onAddToShoppingList,
  notify,
}: MealPlanViewProps) {
  const today = useToday();
  const locale = userLocale();
  const firstDay = firstDayOfWeek(locale);
  /** A day in the week the user went to; null follows today, also past midnight. */
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [announcement, setAnnouncement] = useState<Announcement>({ count: 0, text: '' });
  /** The weeks the user chose to add, by first day; whether anything was added is not known here. */
  const [sentWeeks, setSentWeeks] = useState<ReadonlySet<string>>(new Set());
  const focusAfterChange = useFocusAfterChange();
  const send = deviceSender(notify);
  const recipesById = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);

  const currentWeek = weekOf(today, firstDay);
  const week = chosenDay ? weekOf(chosenDay, firstDay) : currentWeek;
  const weekEntries = week.flatMap((date) => plan.value.entries.filter((e) => e.date === date));
  /** With `entryId`, shown only while that entry is in the plan: it can be refused, or removed elsewhere. */
  const announce = (text: string, entryId?: string) =>
    setAnnouncement((last) => ({ count: last.count + 1, text, entryId }));
  const isTrue = !announcement.entryId || plan.value.entries.some((e) => e.id === announcement.entryId);
  const closeDialog = () => {
    if (dialog) focusAfterChange(focusTargets(dialog));
    setDialog(null);
  };
  const dayName = (date: string) => formatDay(date, 'full', locale);
  const titleOf = (entry: MealPlanEntry) => recipesById.get(entry.recipeId)?.title ?? entry.title;

  const goTo = (day: string) => {
    setChosenDay(currentWeek.includes(day) ? null : day);
    announce('');
  };

  const handlePick = (recipe: Recipe, date: string) => {
    const entry = newEntry(recipe, date, recipe.servings);
    const { added, removed } = addEntry(plan.value, entry, today);
    if (added) {
      plan.update((current) => addEntry(current, entry, today).plan);
      announce(`"${recipe.title}" is planned for ${dayName(date)}.${removedNote(removed)}`, entry.id);
    } else {
      announce(PLAN_FULL_MESSAGE);
    }
    closeDialog();
  };

  /** `opened` is what the form started from: a field that still has its value was not changed. */
  const handleChange = (opened: MealPlanEntry, date: string, servings: number) => {
    const newDate = date === opened.date ? undefined : date;
    const newServings = servings === opened.servings ? undefined : servings;
    const change = (current: MealPlan) => changeEntry(current, opened.id, newDate, newServings);
    // With what another device changed meanwhile, or undefined when it removed the recipe.
    const planned = change(plan.value).entries.find((e) => e.id === opened.id);
    if (planned) {
      plan.update(change);
      const what = `${dayName(planned.date)}, ${servingsText(planned.servings)}`;
      announce(`"${titleOf(planned)}" is planned for ${what}.`, planned.id);
    } else {
      announce(`"${titleOf(opened)}" was removed in another tab or on another device, so it was not changed.`);
    }
    closeDialog();
  };

  const handleRemove = (entry: MealPlanEntry) => {
    plan.update((current) => removeEntry(current, entry.id));
    announce(`"${titleOf(entry)}" was removed from ${dayName(entry.date)}.`);
    focusAfterChange([addButtonId(entry.date)]);
  };

  const missingIds = weekEntries.map((e) => e.recipeId).filter((id) => !recipesById.has(id));
  useEffect(() => {
    // After every render, because `look` itself knows what was looked for already.
    if (recipesReady && plan.status === 'ready') missing.look(missingIds);
  });

  const additions = shoppingAdditions(weekEntries, recipesById);
  const handleShopping = () => {
    onAddToShoppingList(additions);
    setSentWeeks(new Set(sentWeeks).add(week[0]));
    closeDialog();
  };

  if (plan.status === 'loading') {
    return (
      <section className="meal-plan" aria-label="Meal plan" aria-busy="true">
        <p className="empty-state" role="status">
          Loading your meal plan...
        </p>
      </section>
    );
  }

  if (plan.status === 'failed') {
    return (
      <section className="meal-plan" aria-label="Meal plan">
        <div className="empty-state" role="alert">
          <CalendarDays size={40} />
          <h3>Couldn&apos;t load your meal plan</h3>
          {plan.problem && <p>{plan.problem}</p>}
          <button type="button" className="btn btn-primary" onClick={plan.reload}>
            <RotateCcw size={16} /> Try again
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="meal-plan" aria-label="Meal plan">
      <div className="meal-plan-top">
        <div>
          <h2 className="hero-title">Meal plan</h2>
          <p className="hero-subtitle" aria-live="polite">
            {dayName(week[0])} to {dayName(week[6])}
          </p>
        </div>
        <div className="meal-plan-nav" role="group" aria-label="Week">
          <button type="button" className="btn btn-secondary" onClick={() => goTo(addDays(week[0], -7))}>
            <ChevronLeft size={16} /> Previous<span className="sr-only"> week</span>
          </button>
          <button type="button" id={THIS_WEEK_BUTTON_ID} className="btn btn-secondary" onClick={() => goTo(today)}>
            This week
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => goTo(addDays(week[0], 7))}>
            Next<span className="sr-only"> week</span> <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {plan.problem && (
        <div className="alert-banner alert-danger meal-plan-problem" role="alert">
          <span>{plan.problem}</span>
          <button type="button" className="btn btn-secondary" onClick={plan.reload}>
            Reload the plan
          </button>
        </div>
      )}

      <div className="meal-plan-shopping">
        <button
          type="button"
          id={SHOPPING_BUTTON_ID}
          className="btn btn-primary"
          disabled={additions.length === 0 || !recipesReady}
          onClick={() => setDialog({ kind: 'shopping' })}
        >
          <ShoppingCart size={16} /> Add this week to the shopping list
        </button>
        {send && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={weekEntries.length === 0}
            onClick={() => send({ text: weekMessage(week, weekEntries, titleOf, locale) })}
          >
            <Send size={16} aria-hidden="true" /> Send this week
          </button>
        )}
      </div>

      <div className="meal-plan-messages">
        {/* Always in the page, so its text is announced; the key makes a repeated message new. */}
        <div role="status">{isTrue && announcement.text && <p key={announcement.count}>{announcement.text}</p>}</div>
        {plan.saving && !plan.problem && <p className="muted-copy">Saving...</p>}
      </div>

      {weekEntries.length === 0 && (
        <p className="meal-plan-empty">Nothing is planned for this week. Choose Add on a day to plan a recipe.</p>
      )}

      <ol className="meal-days">
        {week.map((date) => (
          <MealPlanDay
            key={date}
            date={date}
            isToday={date === today}
            locale={locale}
            entries={weekEntries.filter((e) => e.date === date)}
            recipes={recipesById}
            recipesReady={recipesReady}
            missingState={missing.stateOf}
            onAdd={() => setDialog({ kind: 'add', date })}
            onOpen={onOpenRecipe}
            onChange={(entry) => setDialog({ kind: 'change', entry })}
            onRemove={handleRemove}
          />
        ))}
      </ol>

      {dialog?.kind === 'add' && (
        <MealPlanPicker
          dayName={dayName(dialog.date)}
          recipes={recipes}
          recipesReady={recipesReady}
          onPick={(recipe) => handlePick(recipe, dialog.date)}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'change' && (
        <MealPlanDialog title="Change planned recipe" onClose={closeDialog}>
          <p className="meal-plan-recipe-name">{titleOf(dialog.entry)}</p>
          <MealPlanEntryForm
            initialDate={dialog.entry.date}
            initialServings={dialog.entry.servings}
            keptDate={dialog.entry.date}
            submitLabel="Save"
            onSubmit={(date, servings) => handleChange(dialog.entry, date, servings)}
            onCancel={closeDialog}
          />
        </MealPlanDialog>
      )}
      {dialog?.kind === 'shopping' && (
        <MealPlanShoppingDialog
          entries={weekEntries}
          recipes={recipesById}
          recipesReady={recipesReady}
          missingState={missing.stateOf}
          alreadySent={sentWeeks.has(week[0])}
          onConfirm={handleShopping}
          onClose={closeDialog}
        />
      )}
    </section>
  );
}
