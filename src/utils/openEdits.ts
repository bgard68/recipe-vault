// Shopping list lines whose edit form is open. The list can be read again meanwhile, with a line
// checked off, joined to another one or deleted on another device. Its form stays where it is, so
// what the user is typing is kept, and takes the place of the lines it was opened on.
import type { ShoppingList } from '../types/kitchen';
import { occurrenceKeys } from './listKeys';
import { shoppingRows, type ShoppingRow } from './shoppingList';

/** A row on screen; `open` when its edit form is, and then it is the row as it was at that time. */
export interface ShownRow extends ShoppingRow {
  key: string;
  open: boolean;
}

export interface OpenEdit {
  row: ShownRow;
  /** Its place on the list then, for a line that is deleted since. */
  at: number;
}

export function placeOf(list: ShoppingList, ids: readonly string[]): number {
  return list.items.findIndex((item) => ids.includes(item.id));
}

/** The list's rows, with the open forms in their places. */
export function rowsWithEdits(list: ShoppingList, edits: readonly OpenEdit[]): ShownRow[] {
  const inForms = new Set(edits.flatMap(({ row }) => row.ids));
  const rest = shoppingRows({ items: list.items.filter((item) => !inForms.has(item.id)) });
  const keys = occurrenceKeys(rest.map((row) => row.ids[0]));
  const rows = rest.map((row, index): ShownRow => ({ ...row, key: keys[index], open: false }));
  if (edits.length === 0) return rows;

  const placed = [
    ...edits.map(({ row, at }) => {
      const place = placeOf(list, row.ids);
      return { row, place: place < 0 ? at : place };
    }),
    ...rows.map((row) => ({ row, place: placeOf(list, row.ids) })),
  ];
  return placed.sort((a, b) => a.place - b.place).map(({ row }) => row);
}

/** What another device did meanwhile to the lines of an open form that changes where they are. */
export type LineNews = 'checked' | 'unchecked' | 'deleted';

export function newsOf(list: ShoppingList, { ids, item }: ShoppingRow): LineNews | null {
  const lines = list.items.filter((line) => ids.includes(line.id));
  if (lines.length === 0) return 'deleted';
  const checked = lines.every((line) => line.checked);
  if (checked === item.checked) return null;
  return checked ? 'checked' : 'unchecked';
}
