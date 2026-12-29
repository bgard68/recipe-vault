import { useRef, useState } from 'react';
import type { ShoppingList, UserDocument } from '../types/kitchen';
import { placeOf, type ShownRow } from '../utils/openEdits';
import { moveRowBefore, moveRowToEnd, type ListChange } from '../utils/shoppingList';
import { itemText } from '../utils/shoppingText';
import { movedMessage, type MoveControl, type MoveDirection } from './useMoveIngredient';
import { useRowDrag } from './useRowDrag';

interface UseShoppingListOrderOptions {
  list: UserDocument<ShoppingList>;
  /** The rows on screen, open forms included: these are the positions a row can have. */
  shown: ShownRow[];
  /** Keeps the focus with the row: see useShoppingListFocus. */
  moving: (row: ShownRow, control: MoveControl) => void;
  announce: (text: string) => void;
}

/** Puts the shopping list's rows in another order, by dragging their grips or with their arrows. */
export function useShoppingListOrder({ list, shown, moving, announce }: UseShoppingListOrderOptions) {
  const { value, status, update } = list;
  const listRef = useRef<HTMLUListElement>(null);
  // The row whose grip was tapped, which shows its arrows on a phone until another tap.
  const [arrowsOn, setArrowsOn] = useState<string | null>(null);

  const moveTo = (row: ShownRow, to: number, control: MoveControl, change: ListChange) => {
    // Beside a form whose line was deleted elsewhere there is no place to move to.
    if (change(value) === value) return;
    moving(row, control);
    update(change);
    announce(movedMessage(itemText(row.item), to, shown.length));
  };

  const move = (row: ShownRow, direction: MoveDirection) => {
    const from = shown.indexOf(row);
    const to = direction === 'up' ? from - 1 : from + 1;
    const other = shown[to];
    moveTo(row, to, direction, direction === 'up' ? moveRowBefore(row.ids, other.ids) : moveRowBefore(other.ids, row.ids));
  };

  const drop = (rowKey: string, to: number) => {
    const from = shown.findIndex((row) => row.key === rowKey);
    // The list may have gone out of use during the drag, and then nothing on it can be changed.
    if (status !== 'ready' || from === -1 || from === to) return;
    const { ids } = shown[from];
    // Going down, the row passes the one at `to`, and lands before the one after that. A form whose
    // line was deleted elsewhere is no longer on the list, so the first one after it that is counts.
    const next = shown.slice(to < from ? to : to + 1).find((row) => placeOf(value, row.ids) >= 0);
    moveTo(shown[from], to, 'grip', next ? moveRowBefore(ids, next.ids) : moveRowToEnd(ids));
  };

  const { draggedKey, gripProps } = useRowDrag({
    listRef,
    onDrop: drop,
    onTap: (rowKey) => setArrowsOn((prev) => (prev === rowKey ? null : rowKey)),
  });

  return { listRef, arrowsOn, draggedKey, gripProps, move };
}
