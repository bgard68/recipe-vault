// What a meal plan and a shopping list may hold, checked on the way in (an API answer or this
// browser's localStorage, both untrusted) and on every change before it is kept. The limits are
// the API's (KITCHEN_LIMITS), so a change it would refuse is refused before it is shown.
import {
  KITCHEN_LIMITS,
  type MealPlan,
  type MealPlanEntry,
  type ShoppingItem,
  type ShoppingList,
} from '../types/kitchen';
import { isDay } from './calendarDays';
import { removedNote } from './mealPlan';
import { shorten } from './pastedText';

/** What both documents are made of: rows with an id that is unique in the document. */
interface DocumentRow {
  id: string;
}

/** A row as the user knows it: by its item or its recipe's title. */
export interface NamedRow extends DocumentRow {
  name: string;
}

/** What the shared code (saving, conflicts) must know about one of the two documents. */
export interface DocumentKind<T> {
  /** As the user reads it: "meal plan". */
  name: string;
  /** What it holds, in the plural: "items". */
  rowsName: string;
  /** The field that holds its rows. */
  listField: 'entries' | 'items';
  empty: T;
  /** How many rows it can hold, and the refusal of one with more. */
  full: { max: number; message: string };
  /**
   * Only for a document that makes room for a new row: tells the user how many stored ones that
   * cost. In the shopping list a new total takes the place of its own lines, which is no loss.
   */
  replacedText?: (count: number) => string;
  rows: (value: T) => NamedRow[];
  /**
   * A complete document from untrusted data, rebuilt field by field: unusable rows are left out,
   * long texts are cut. Null when it is no such document at all, which is not the same as empty.
   */
  read: (value: unknown) => T | null;
  /** Why the document cannot be kept as it is, for the user, or null. */
  refusal: (value: T) => string | null;
}

/** Compares by value. Both sides must come from DocumentKind.read, which fixes the field order. */
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** So that a change function that writes into its argument fails at once, not after a conflict. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
/** A recipe's own limit, on the server too (RecipeRules.Servings). */
const MAX_SERVINGS = 100;

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Half a character (an unpaired surrogate) cannot be sent as UTF-8, and the API refuses the whole
 * document over one. It becomes the usual sign for an unreadable character, of the same length.
 */
function text(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? shorten(value.replace(/\p{Surrogate}/gu, '\uFFFD'), maxLength) : '';
}

/** Blank for the API: .NET also counts U+0085 (next line) as white space, JavaScript does not. */
export const isBlank = (value: string): boolean => /^[\s\u0085]*$/.test(value);

const tooLong = (what: string, max: number) => `${what} is too long. It can have ${max} characters at most.`;

function planEntry(raw: Raw): MealPlanEntry {
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    date: typeof raw.date === 'string' ? raw.date : '',
    recipeId: typeof raw.recipeId === 'string' ? raw.recipeId : '',
    title: text(raw.title, KITCHEN_LIMITS.titleLength),
    servings: typeof raw.servings === 'number' ? raw.servings : 0,
  };
}

function planEntryProblem(entry: MealPlanEntry): string | null {
  if (!ID.test(entry.id)) return 'A planned recipe has an invalid id.';
  // The API's dates begin with the year 1.
  if (!isDay(entry.date) || entry.date.startsWith('0000')) return 'A planned recipe has no valid day.';
  if (!ID.test(entry.recipeId)) return 'A planned recipe names no valid recipe.';
  if (entry.title.length > KITCHEN_LIMITS.titleLength) return tooLong('A recipe title', KITCHEN_LIMITS.titleLength);
  if (!Number.isInteger(entry.servings) || entry.servings < 1 || entry.servings > MAX_SERVINGS) {
    return `Servings must be a whole number from 1 to ${MAX_SERVINGS}.`;
  }
  return null;
}

function shoppingItem(raw: Raw): ShoppingItem {
  const sources: unknown[] = Array.isArray(raw.sources) ? raw.sources.slice(0, KITCHEN_LIMITS.sources) : [];
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    amount: text(raw.amount, KITCHEN_LIMITS.amountLength),
    unit: text(raw.unit, KITCHEN_LIMITS.unitLength),
    item: text(raw.item, KITCHEN_LIMITS.itemLength),
    checked: raw.checked === true,
    sources: sources.map((s) => text(s, KITCHEN_LIMITS.titleLength)).filter((s) => !isBlank(s)),
  };
}

function shoppingItemProblem(item: ShoppingItem): string | null {
  if (!ID.test(item.id)) return 'An item has an invalid id.';
  if (isBlank(item.item)) return 'An item has no name.';
  if (item.item.length > KITCHEN_LIMITS.itemLength) return tooLong('An item', KITCHEN_LIMITS.itemLength);
  if (item.amount.length > KITCHEN_LIMITS.amountLength) return tooLong('An amount', KITCHEN_LIMITS.amountLength);
  if (item.unit.length > KITCHEN_LIMITS.unitLength) return tooLong('A unit', KITCHEN_LIMITS.unitLength);
  if (item.sources.length > KITCHEN_LIMITS.sources) {
    return `An item can name ${KITCHEN_LIMITS.sources} recipes at most.`;
  }
  if (item.sources.some((s) => s.length > KITCHEN_LIMITS.titleLength)) {
    return tooLong('A recipe title', KITCHEN_LIMITS.titleLength);
  }
  return null;
}

/** The usable rows of an untrusted list, the first of each id, never more than `max`. */
function readRows<R extends DocumentRow>(
  value: unknown,
  max: number,
  build: (raw: Raw) => R,
  problem: (row: R) => string | null
): R[] | null {
  if (!Array.isArray(value)) return null;
  const rows = new Map<string, R>();
  for (const raw of value as unknown[]) {
    if (rows.size === max) break;
    if (!isObject(raw)) continue;
    const row = build(raw);
    if (problem(row) === null && !rows.has(row.id)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

function rowsRefusal<R extends DocumentRow>(
  rows: readonly R[],
  full: { max: number; message: string },
  problem: (row: R) => string | null
): string | null {
  if (rows.length > full.max) return full.message;
  if (new Set(rows.map((row) => row.id)).size !== rows.length) return 'The same entry is in it twice.';
  for (const row of rows) {
    const found = problem(row);
    if (found) return found;
  }
  return null;
}

const FULL_PLAN = {
  max: KITCHEN_LIMITS.planEntries,
  message: `The meal plan can hold ${KITCHEN_LIMITS.planEntries} recipes at most.`,
};

const FULL_LIST = {
  max: KITCHEN_LIMITS.shoppingItems,
  message: `The shopping list can hold ${KITCHEN_LIMITS.shoppingItems} items at most.`,
};

export const MEAL_PLAN: DocumentKind<MealPlan> = {
  name: 'meal plan',
  rowsName: 'planned recipes',
  listField: 'entries',
  empty: { entries: [] },
  full: FULL_PLAN,
  replacedText: (count) => removedNote(count).trim(),
  rows: ({ entries }) => entries.map(({ id, title }) => ({ id, name: title })),
  read: (value) => {
    const entries = isObject(value) ? readRows(value.entries, FULL_PLAN.max, planEntry, planEntryProblem) : null;
    return entries && { entries };
  },
  refusal: ({ entries }) => rowsRefusal(entries, FULL_PLAN, planEntryProblem),
};

export const SHOPPING_LIST: DocumentKind<ShoppingList> = {
  name: 'shopping list',
  rowsName: 'items',
  listField: 'items',
  empty: { items: [] },
  full: FULL_LIST,
  rows: ({ items }) => items.map(({ id, item }) => ({ id, name: item })),
  read: (value) => {
    const items = isObject(value) ? readRows(value.items, FULL_LIST.max, shoppingItem, shoppingItemProblem) : null;
    return items && { items };
  },
  refusal: ({ items }) => rowsRefusal(items, FULL_LIST, shoppingItemProblem),
};
