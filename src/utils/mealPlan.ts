import { KITCHEN_LIMITS, type MealPlan, type MealPlanEntry } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { addDays, isDay } from './calendarDays';
import { makeId } from './format';

/**
 * Every change here is a function of the current plan that can be applied again: after a conflict
 * with another tab or device, useUserDocument applies it to their version. So ids are made
 * before the change, new values are absolute ("6 servings", not "one more"), and a change that
 * is already in the plan returns the plan as it is.
 */

/** As for a recipe (RecipeRules.Servings). The API refuses the whole plan over one entry outside it. */
export const MAX_SERVINGS = 100;
/** When the plan is full, only entries older than this are removed to make room. */
const KEEP_DAYS = 8 * 7;
/** A day further from today than this is taken for a slip of the keyboard, such as the year 0206. */
const PLANNING_RANGE_DAYS = 366;

function isValidServings(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_SERVINGS;
}

/** The nearest servings a plan can hold, for a number that comes from a recipe. */
export function clampServings(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_SERVINGS, Math.max(1, Math.round(value)));
}

export function newEntry(recipe: Recipe, date: string, servings: number): MealPlanEntry {
  return {
    id: makeId('meal'),
    date,
    recipeId: recipe.id,
    title: recipe.title,
    servings: clampServings(servings),
  };
}

export interface AddResult {
  plan: MealPlan;
  /** True when the entry is in the plan; false when there was no room. */
  added: boolean;
  /** How many old entries were removed to make room. */
  removed: number;
}

/**
 * The plan with the entry added. A full plan first loses its oldest entries of more than 8 weeks
 * ago, only as many as needed; when that is not enough, or the new entry is that old itself,
 * nothing changes.
 */
export function addEntry(plan: MealPlan, entry: MealPlanEntry, today: string): AddResult {
  if (plan.entries.some((e) => e.id === entry.id)) return { plan, added: true, removed: 0 };

  const excess = plan.entries.length + 1 - KITCHEN_LIMITS.planEntries;
  if (excess <= 0) return { plan: { entries: [...plan.entries, entry] }, added: true, removed: 0 };

  const cutoff = addDays(today, -KEEP_DAYS);
  // Days as YYYY-MM-DD sort as text in calendar order.
  const oldest = plan.entries
    .filter((e) => e.date < cutoff)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, excess);
  // An entry as old as those would be the next one removed, and making the adds again would then
  // put it back in place of another old entry.
  if (oldest.length < excess || entry.date < cutoff) return { plan, added: false, removed: 0 };
  const dropped = new Set(oldest);
  const kept = plan.entries.filter((e) => !dropped.has(e));
  return { plan: { entries: [...kept, entry] }, added: true, removed: excess };
}

/**
 * The plan with the entry on another day, with other servings, or both. Leave out what the user did
 * not change: it then stays as this plan has it, which another device may have changed.
 */
export function changeEntry(plan: MealPlan, id: string, date?: string, servings?: number): MealPlan {
  const entry = plan.entries.find((e) => e.id === id);
  if (!entry) return plan;
  const changed = { ...entry, date: date ?? entry.date, servings: servings ?? entry.servings };
  if (changed.date === entry.date && changed.servings === entry.servings) return plan;
  return { entries: plan.entries.map((e) => (e.id === id ? changed : e)) };
}

export function removeEntry(plan: MealPlan, id: string): MealPlan {
  if (!plan.entries.some((e) => e.id === id)) return plan;
  return { entries: plan.entries.filter((e) => e.id !== id) };
}

export interface ShoppingAddition {
  recipe: Recipe;
  factor: number;
}

/** The planned recipes that still exist, each with its amounts' factor. */
export function shoppingAdditions(entries: MealPlanEntry[], recipes: Map<string, Recipe>): ShoppingAddition[] {
  return entries.flatMap((entry) => {
    const recipe = recipes.get(entry.recipeId);
    if (!recipe) return [];
    // A recipe with no servings cannot be scaled; its amounts are used as they are.
    return [{ recipe, factor: recipe.servings > 0 ? entry.servings / recipe.servings : 1 }];
  });
}

export const PLAN_FULL_MESSAGE = `The meal plan is full (${KITCHEN_LIMITS.planEntries} recipes). Remove some planned recipes, then try again.`;

/** True both while the recipes load and after that failed; Recipes then has a "Try again" button. */
export const RECIPES_NOT_LOADED_MESSAGE =
  'Your recipes are not loaded yet. If they do not appear here, open Recipes to try again.';

export const servingsText = (count: number): string => `${count} ${count === 1 ? 'serving' : 'servings'}`;

/** Says when old entries were removed to make room; '' when none were. */
export function removedNote(removed: number): string {
  if (removed === 0) return '';
  const what = removed === 1 ? '1 recipe' : `${removed} recipes`;
  return ` The plan was full, so ${what} planned more than 8 weeks ago ${removed === 1 ? 'was' : 'were'} removed.`;
}

/** What is wrong with a day typed for a planned recipe, or null. `kept` is the day it has now. */
export function dayError(date: string, today: string, kept?: string): string | null {
  if (!isDay(date)) return 'Choose a day.';
  if (date === kept) return null;
  const tooFar = date < addDays(today, -PLANNING_RANGE_DAYS) || date > addDays(today, PLANNING_RANGE_DAYS);
  return tooFar ? 'Choose a day within a year of today.' : null;
}

/** The servings typed, or null when they are not a whole number in range. */
export function parseServings(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return isValidServings(value) ? value : null;
}
