import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { moveRow, type IngredientRow } from '../utils/formRows';

export type MoveDirection = 'up' | 'down';

/** What a row was moved with, which keeps the focus. */
export type MoveControl = MoveDirection | 'grip';

/** Marks a row's grip, so that focus can stay on it when the row is dropped. */
export const GRIP_BUTTON = { 'data-grip': '' };

/** What is announced when the row called `name` is now at the position `to`, counted from 0. */
export const movedMessage = (name: string, to: number, total: number) =>
  `${name.charAt(0).toUpperCase()}${name.slice(1)} moved to position ${to + 1} of ${total}`;

interface UseMoveIngredientOptions {
  ingredients: IngredientRow[];
  setIngredients: Dispatch<SetStateAction<IngredientRow[]>>;
}

/**
 * What a row is called in its grip, its move buttons and the announcement: its ingredient, its position
 * when that is blank, or both when another row has the same ingredient.
 */
export function rowName(rows: IngredientRow[], index: number): string {
  const nameOf = (row: IngredientRow) => row.item.trim().toLowerCase();
  const name = nameOf(rows[index]);
  if (!name) return `ingredient ${index + 1}`;
  const repeated = rows.some((row, i) => i !== index && nameOf(row) === name);
  return repeated ? `${rows[index].item.trim()} (ingredient ${index + 1})` : rows[index].item.trim();
}

/** Moves ingredient rows, keeping focus with the moved row and announcing its new position. */
export function useMoveIngredient({ ingredients, setIngredients }: UseMoveIngredientOptions) {
  const [lastMove, setLastMove] = useState<{
    count: number;
    rowKey: string;
    control: MoveControl;
    message: string;
  } | null>(null);
  const movedRowRef = useRef<HTMLDivElement>(null);

  // Reordering the page can drop focus, and a button that becomes disabled at the end of the
  // list cannot hold it, so the row's other move button takes it then.
  useLayoutEffect(() => {
    if (!lastMove) return;
    const row = movedRowRef.current;
    const button =
      lastMove.control === 'grip'
        ? row?.querySelector<HTMLButtonElement>('button[data-grip]')
        : (row?.querySelector<HTMLButtonElement>(`button[data-move="${lastMove.control}"]:not(:disabled)`) ??
          row?.querySelector<HTMLButtonElement>('button[data-move]:not(:disabled)'));
    button?.focus();
  }, [lastMove]);

  const moveTo = (rowKey: string, to: number, control: MoveControl) => {
    const from = ingredients.findIndex((row) => row.rowKey === rowKey);
    if (from === -1 || from === to) return;
    const name = rowName(ingredients, from);
    setIngredients((prev) => moveRow(prev, rowKey, to - from));
    setLastMove((prev) => ({
      count: (prev?.count ?? 0) + 1,
      rowKey,
      control,
      message: movedMessage(name, to, ingredients.length),
    }));
  };

  const move = (index: number, direction: MoveDirection) =>
    moveTo(ingredients[index].rowKey, direction === 'up' ? index - 1 : index + 1, direction);

  /** A dragged row was let go at this position; its own one changes and announces nothing. */
  const drop = (rowKey: string, to: number) => moveTo(rowKey, to, 'grip');

  return { lastMove, movedRowRef, move, drop };
}
