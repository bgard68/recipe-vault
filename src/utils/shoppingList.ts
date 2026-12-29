// The shopping list's changes. Each is a function of the current list, because UserDocument.update
// may apply it again, also to a list that already holds it: applying one twice in a row must be
// harmless. After other changes it may not be: what was removed since can come back.
// So adding a recipe only ever adds lines, with ids fixed at the click, and never changes an
// amount that is stored. Lines for the same thing are combined on screen (shoppingRows).
import { KITCHEN_LIMITS, type ShoppingItem, type ShoppingList } from '../types/kitchen';
import type { Ingredient, Recipe } from '../types/recipe';
import { isBlank } from './kitchenSanitize';
import { parsePastedIngredient } from './pastedAmount';
import { shorten } from './pastedText';
import { REST_OF_NUMBER } from './scaleIngredient';
import { combine, finishLine, mergedSources, mergeInto, readLine, type Line } from './shoppingCombine';
import { itemText } from './shoppingText';

export interface RecipeAddition {
  recipe: Recipe;
  factor: number;
}

export interface AddResult {
  list: ShoppingList;
  /** Ingredients now on the list, on a line of their own or merged into another. */
  added: number;
  /** Ingredients dropped because the list was full. */
  leftOut: number;
}

export type ListChange = (current: ShoppingList) => ShoppingList;

/** Leaves room in an id's 100 characters for the line's number. */
const ADDITION_ID = /^[A-Za-z0-9_-]{8,90}$/;

/**
 * The old quick-paste list saved '2-3 cloves garlic' as '2' and '-3 cloves garlic', and '2% milk' as
 * '2' and '% milk'. Such a row is put back into the line it was, and read again.
 */
function wholeRow({ amount, unit, item }: ItemFields): ItemFields {
  if (!amount || unit || !REST_OF_NUMBER.test(item)) return { amount, unit, item };
  // Its spaces were lost: a word, a sign or a fraction character needs one before it.
  const whole = `${amount}${/^[\p{L}\p{No}&+]/u.test(item) ? ' ' : ''}${item}`;
  const read = parsePastedIngredient(whole);
  return read.amount ? read : { amount: '', unit: '', item: whole };
}

function ingredientLine(ingredient: Ingredient, title: string, factor: number): Line {
  const { amount, unit, item: name } = wholeRow({
    amount: shorten(ingredient.amount.trim(), KITCHEN_LIMITS.amountLength),
    unit: shorten(ingredient.unit.trim(), KITCHEN_LIMITS.unitLength),
    item: shorten(ingredient.item.trim(), KITCHEN_LIMITS.itemLength),
  });
  const item: ShoppingItem = {
    id: '',
    amount,
    unit,
    item: shorten(name, KITCHEN_LIMITS.itemLength),
    checked: false,
    sources: title ? [title] : [],
  };
  return readLine(item, factor);
}

/**
 * The list with the recipes' ingredients added, as new lines. `additionId` (makeId) stands for one
 * press of the button and must be made before `update`: a list that still holds a line of that
 * addition comes back unchanged. When none is left (all removed, or replaced by a new total), the
 * list no longer shows that it was added, and applying it again adds it again.
 */
export function addRecipesToList(current: ShoppingList, additions: RecipeAddition[], additionId: string): AddResult {
  // A missing id would become the text 'undefined', and the next addition would be taken for this one.
  if (typeof additionId !== 'string' || !ADDITION_ID.test(additionId)) throw new Error('addRecipesToList needs an id made with makeId().');
  const prefix = `${additionId}-line-`;
  if (current.items.some((item) => item.id.startsWith(prefix))) return { list: current, added: 0, leftOut: 0 };

  const room = KITCHEN_LIMITS.shoppingItems - current.items.length;
  const lines: Line[] = [];
  let added = 0;
  let leftOut = 0;
  for (const { recipe, factor } of additions) {
    const times = Number.isFinite(factor) && factor > 0 ? factor : 1;
    const title = shorten(recipe.title.trim(), KITCHEN_LIMITS.titleLength);
    for (const ingredient of recipe.ingredients) {
      if (isBlank(ingredient.item)) continue;
      const line = ingredientLine(ingredient, title, times);
      if (mergeInto(lines, line, KITCHEN_LIMITS.sources)) {
        added++;
      } else if (lines.length < room) {
        lines.push(line);
        added++;
      } else {
        leftOut++;
      }
    }
  }
  if (added === 0) return { list: current, added, leftOut };
  const items = lines.map((line, index) => ({ ...finishLine(line), id: `${prefix}${index}` }));
  return { list: { items: [...current.items, ...items] }, added, leftOut };
}

/** One row on screen: the stored lines for the same thing, with their total. */
export interface ShoppingRow {
  ids: string[];
  item: ShoppingItem;
}

/** The stored lines as rows. Only unchecked amounts are added up; checked and unchecked lines are never combined. */
export function shoppingRows(list: ShoppingList): ShoppingRow[] {
  return combine(list.items);
}

export type ItemFields = Pick<ShoppingItem, 'amount' | 'unit' | 'item'>;

/** What is wrong with an item the user typed, or null. */
export function fieldsProblem({ amount, unit, item }: ItemFields): string | null {
  if (isBlank(item)) return 'Enter an item.';
  if (item.length > KITCHEN_LIMITS.itemLength) {
    return `An item can have at most ${KITCHEN_LIMITS.itemLength} characters.`;
  }
  if (amount.length > KITCHEN_LIMITS.amountLength || unit.length > KITCHEN_LIMITS.unitLength) {
    return `An amount or a unit can have at most ${KITCHEN_LIMITS.amountLength} characters.`;
  }
  return null;
}

/**
 * '2 lb potatoes' as a line, with its new id. parsePastedIngredient splits with
 * parseIngredientLine, and also keeps '1-2 onions' and '2% milk' from being split wrongly.
 */
export function typedItem(text: string): ShoppingItem {
  const { id, amount, unit, item } = parsePastedIngredient(text.trim().split(/\s+/).join(' '));
  return { id, amount, unit, item, checked: false, sources: [] };
}

/** To a full list too: the document then refuses the change (kitchenSanitize) and tells the user. */
export function addItem(item: ShoppingItem): ListChange {
  return (current) => {
    const present = current.items.some((other) => other.id === item.id);
    return present ? current : { items: [...current.items, item] };
  };
}

/**
 * Edits a row. A new name goes to each of its lines. A new amount or unit is the user's own total,
 * so it goes to the first line still there and the row's other lines go. Checked off on another
 * device meanwhile, it stays so, unless that was only part of it: then there is still some to buy.
 */
export function editRow({ ids, item: shown }: ShoppingRow, changes: Partial<ItemFields>): ListChange {
  const inRow = new Set(ids);
  const newTotal = ids.length > 1 && (changes.amount !== undefined || changes.unit !== undefined);
  return (current) => {
    if (!newTotal) {
      return { items: current.items.map((item) => (inRow.has(item.id) ? { ...item, ...changes } : item)) };
    }
    const lines = current.items.filter((item) => inRow.has(item.id));
    const total = { amount: shown.amount, unit: shown.unit, item: shown.item, ...changes };
    return asOneLine(current, inRow, { ...total, checked: lines.every((line) => line.checked) });
  };
}

/**
 * The row's lines as one: `total` goes to the first line still there, which keeps its id and its
 * place and gets every line's recipes, and the row's other lines go. A list with none of them left
 * comes back as it is.
 */
function asOneLine(current: ShoppingList, inRow: Set<string>, total: ItemFields & { checked: boolean }): ShoppingList {
  const lines = current.items.filter((item) => inRow.has(item.id));
  if (lines.length === 0) return current;
  const sources = lines
    .reduce<string[]>((all, line) => mergedSources(all, line.sources), [])
    .slice(0, KITCHEN_LIMITS.sources);
  return {
    items: current.items.flatMap((item) => {
      if (!inRow.has(item.id)) return [item];
      return item.id === lines[0].id ? [{ ...item, ...total, sources }] : [];
    }),
  };
}

/** Checks or unchecks the lines the user saw. One that another device added since stays as it is. */
export function setChecked(ids: string[], checked: boolean): ListChange {
  const chosen = new Set(ids);
  return (current) => ({
    items: current.items.map((item) => (chosen.has(item.id) ? { ...item, checked } : item)),
  });
}

/**
 * Checks or unchecks a row where it stands. Checked amounts are never added up (shoppingCombine),
 * so a row of several lines would fall apart when checked: '3 onions' would turn into '1 onion'
 * here and '2 onions' further down. It becomes one checked line that says the total the user saw,
 * on the first line still there. Lines another device added since stay as they are.
 */
export function checkRow({ ids, item: shown }: ShoppingRow, checked: boolean): ListChange {
  const inRow = new Set(ids);
  return (current) => {
    const left = current.items.filter((item) => inRow.has(item.id)).length;
    if (left === 0) return current;
    if (!checked || left === 1) return setChecked(ids, checked)(current);
    return asOneLine(current, inRow, { amount: shown.amount, unit: shown.unit, item: shown.item, checked: true });
  };
}

/**
 * Moves a row up or down: the lines with `ids` go, in their own order, right before the first line
 * still there of `beforeIds`. Rows stand where their first line stands (combine), so that is enough
 * to put the one row before the other, also when its lines were apart. Up is
 * moveRowBefore(row.ids, rowAbove.ids), down is moveRowBefore(rowBelow.ids, row.ids). With either
 * row gone, or both the same, there is no place to move to and the list comes back as it is.
 */
export function moveRowBefore(ids: string[], beforeIds: string[]): ListChange {
  const moving = new Set(ids);
  const target = new Set(beforeIds);
  const overlap = ids.some((id) => target.has(id));
  return (current) => {
    if (overlap) return current;
    const moved = current.items.filter((item) => moving.has(item.id));
    const rest = current.items.filter((item) => !moving.has(item.id));
    const at = rest.findIndex((item) => target.has(item.id));
    if (moved.length === 0 || at < 0) return current;
    const items = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
    // Already there, as when the change is applied again: the same list, so nothing is saved.
    return items.every((item, index) => item === current.items[index]) ? current : { items };
  };
}

/**
 * Moves a row to the end: the lines with `ids` go after all others, in their own order. With none
 * of them left, or all of them there already, the list comes back as it is.
 */
export function moveRowToEnd(ids: string[]): ListChange {
  const moving = new Set(ids);
  return (current) => {
    const moved = current.items.filter((item) => moving.has(item.id));
    const items = [...current.items.filter((item) => !moving.has(item.id)), ...moved];
    return items.every((item, index) => item === current.items[index]) ? current : { items };
  };
}

/** Removes the lines the user saw. One that another device added since stays. */
export function removeItems(ids: string[]): ListChange {
  const chosen = new Set(ids);
  return (current) => ({ items: current.items.filter((item) => !chosen.has(item.id)) });
}

/** Removes the lines the user saw as checked, unless one has been unchecked since. */
export function removeCheckedItems(ids: string[]): ListChange {
  const chosen = new Set(ids);
  return (current) => ({ items: current.items.filter((item) => !(item.checked && chosen.has(item.id))) });
}

/** What is still to buy, one item a line. */
export function listAsText(list: ShoppingList): string {
  return shoppingRows(list)
    .filter(({ item }) => !item.checked)
    .map(({ item }) => `- ${itemText(item)}`)
    .join('\n');
}
