// Which shopping list lines are for the same thing, and their total. Lines are combined only when
// the total is certain; otherwise they stay apart, because a wrong total is worse than two lines.
import { KITCHEN_LIMITS, type ShoppingItem } from '../types/kitchen';
import { shorten } from './pastedText';
import { scaleIngredient } from './scaleIngredient';
import { amountText, foldText, readTotal, sameName, unitsAddUp, unitText, writeTotal, type ShoppingUnit } from './shoppingUnits';

interface Food {
  /** The name up to the first comma, where a plural may differ. */
  head: string;
  tail: string;
  /** False when the text holds another quantity, which adding up would leave wrong. */
  addsUp: boolean;
}

/** 'sugar plus a tablespoon' */
const SECOND_AMOUNT = /(?:\b(?:plus|and|or)|[+&]) ?(?:a|an|one|two|three|four|half)\b/;
/** In '2% milk' and '00 flour' the number is part of the name. */
const NUMBER_IN_NAME = /\b\d{1,3}%|\b00\b/g;

function readFood(item: string): Food {
  const text = foldText(item);
  const comma = text.indexOf(',');
  return {
    head: (comma < 0 ? text : text.slice(0, comma)).trim(),
    tail: comma < 0 ? '' : text.slice(comma + 1).trim(),
    addsUp: !/\p{N}/u.test(text.replace(NUMBER_IN_NAME, '')) && !SECOND_AMOUNT.test(text),
  };
}

/** By the spoon, 'pepper' is the spice and 'peppers' the vegetable. */
const OTHER_FOOD_IN_PLURAL = /(?:^| )(?:pepper|chili|chilli)(?:e?s)?$/;

function sameFood(a: Food, b: Food, measured: boolean): boolean {
  if (a.tail !== b.tail || !sameName(a.head, b.head)) return false;
  return a.head === b.head || !measured || !OTHER_FOOD_IN_PLURAL.test(a.head);
}

/** A line being combined. `total` stays exact; it is rounded once, by finishLine. */
export interface Line {
  /** The ids of the lines in it. */
  ids: string[];
  item: ShoppingItem;
  food: Food;
  /** In the units' smallest unit; null when nothing can be added to the line. */
  total: number | null;
  units: ShoppingUnit[];
  /** True for 'salt to taste': no amount, also not in the name, so twice is the same as once. */
  noAmount: boolean;
  /** True when the amount must be written from the total. */
  rewrite: boolean;
}

/** Whether the unit's and the item's own text stay right when there is more of it, by the recipe window's rules. */
function staysRight({ amount, unit, item }: ShoppingItem): boolean {
  // Any amount will do: only the texts are asked about, except when there is no amount at all.
  const doubled = scaleIngredient({ amount: amount && '1', unit, item }, 2);
  return !doubled.unscaled && doubled.item === item;
}

/** Reads a line, multiplied by `factor` as the recipe window does it. */
export function readLine(item: ShoppingItem, factor = 1): Line {
  const food = readFood(item.item);
  const { total: read, units } = readTotal(item.amount, item.unit);
  const addsUp = food.addsUp && staysRight(item);
  const total = addsUp && read !== null ? read * factor : null;
  const line = { ids: [item.id], item, food, total, units, noAmount: addsUp && !item.amount && !item.unit, rewrite: false };
  if (factor === 1) return line;

  const scaled = scaleIngredient(item, factor);
  if (!scaled.unscaled) {
    // The recipe window's text, unless it had to round a certain total: the line is stored, and a
    // later recipe is added to what it says.
    const shown = readTotal(scaled.amount, item.unit).total;
    if (total !== null && (shown === null || Math.abs(shown - total) > total * 1e-6)) return { ...line, rewrite: true };
    const count = readTotal(scaled.amount, '').total;
    const unit = count === null ? item.unit : unitText(count, units[0]);
    return { ...line, item: { ...item, amount: scaled.amount, unit, item: shorten(scaled.item, KITCHEN_LIMITS.itemLength) } };
  }
  // The recipe window does not read '\u00BD' or '1 cup' as an amount, but the total is certain.
  if (total !== null) return { ...line, rewrite: true };
  // It cannot be multiplied safely ('1 cup' of 'sugar plus 2 tbsp'), so it says how often.
  const amount = shorten(`${amountText(factor)} x ${item.amount}`.trim(), KITCHEN_LIMITS.amountLength);
  return { ...line, item: { ...item, amount } };
}

export function mergedSources(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}

function canMerge(line: Line, extra: Line): boolean {
  if (line.item.checked !== extra.item.checked) return false;
  if (line.noAmount && extra.noAmount) return line.food.head === extra.food.head && line.food.tail === extra.food.tail;
  // Checked amounts are never added up: unchecking a total would put more back on the list than was ticked.
  return (
    !line.item.checked &&
    line.total !== null &&
    extra.total !== null &&
    sameFood(line.food, extra.food, extra.units[0].known !== null) &&
    unitsAddUp(line.units[0], extra.units[0])
  );
}

/** Adds `extra` to the first of `lines` it certainly belongs to; false when there is none. */
export function mergeInto(lines: Line[], extra: Line, maxSources = Infinity): boolean {
  const at = lines.findIndex(
    (line) => canMerge(line, extra) && mergedSources(line.item.sources, extra.item.sources).length <= maxSources
  );
  if (at < 0) return false;
  const line = lines[at];
  // Of 'onion' and 'onions', the plural.
  const named = extra.food.head.length > line.food.head.length ? extra : line;
  lines[at] = {
    ids: [...line.ids, ...extra.ids],
    item: { ...line.item, item: named.item.item, sources: mergedSources(line.item.sources, extra.item.sources) },
    food: named.food,
    total: line.total === null || extra.total === null ? null : line.total + extra.total,
    units: [...line.units, ...extra.units],
    noAmount: line.noAmount,
    rewrite: true,
  };
  return true;
}

/** The line's item, with the amount written from the total when there is a new one. */
export function finishLine({ item, total, units, rewrite }: Line): ShoppingItem {
  return rewrite && total !== null ? { ...item, ...writeTotal(total, units) } : item;
}

/** The items with the same thing combined, in the order each first appears. */
export function combine(items: ShoppingItem[]): { ids: string[]; item: ShoppingItem }[] {
  const lines: Line[] = [];
  for (const item of items) {
    const line = readLine(item);
    if (!mergeInto(lines, line)) lines.push(line);
  }
  return lines.map((line) => ({ ids: line.ids, item: finishLine(line) }));
}
