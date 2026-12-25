// What a shopping list row says on screen, copied, printed and read aloud. The list stores totals as
// exactly as it can, because a later recipe is added to them, so only the text is made readable here.
import type { ShoppingItem } from '../types/kitchen';
import { totalForCooking } from './cookingAmounts';
import { agreeInNumber } from './plurals';

type Fields = Pick<ShoppingItem, 'amount' | 'unit' | 'item'>;
export type ShownItem = Fields & Partial<Pick<ShoppingItem, 'sources'>>;

/**
 * The row as it is shown. An item the user added has no recipe and is shown as typed. An amount typed
 * over a recipe's cannot be told from a total, so '2.7' onions are 2 2/3.
 */
export function shownItem({ amount, unit, item, sources = [] }: ShownItem): Fields {
  return sources.length === 0 ? { amount, unit, item } : agreeInNumber({ ...totalForCooking(amount, unit), item });
}

/** '2 lb potatoes', on one line. */
export function itemText(row: ShownItem): string {
  const { amount, unit, item } = shownItem(row);
  return [amount, unit, item].join(' ').trim().split(/\s+/).join(' ');
}
