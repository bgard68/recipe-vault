import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { moveRow, type IngredientRow } from '../utils/formRows';

export type MoveDirection = 'up' | 'down';

interface UseMoveIngredientOptions {
  ingredients: IngredientRow[];
  setIngredients: Dispatch<SetStateAction<IngredientRow[]>>;
}

/**
 * What a row is called in its move buttons and the announcement: its ingredient, its position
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
    direction: MoveDirection;
    message: string;
  } | null>(null);
  const movedRowRef = useRef<HTMLDivElement>(null);

  // Reordering the page can drop focus, and a button that becomes disabled at the end of the
  // list cannot hold it, so the row's other move button takes it then.
  useLayoutEffect(() => {
    if (!lastMove) return;
    const row = movedRowRef.current;
    const button =
      row?.querySelector<HTMLButtonElement>(`button[data-move="${lastMove.direction}"]:not(:disabled)`) ??
      row?.querySelector<HTMLButtonElement>('button[data-move]:not(:disabled)');
    button?.focus();
  }, [lastMove]);

  const move = (index: number, direction: MoveDirection) => {
    const { rowKey } = ingredients[index];
    const offset = direction === 'up' ? -1 : 1;
    const name = rowName(ingredients, index);
    setIngredients((prev) => moveRow(prev, rowKey, offset));
    setLastMove((prev) => ({
      count: (prev?.count ?? 0) + 1,
      rowKey,
      direction,
      message: `${name.charAt(0).toUpperCase()}${name.slice(1)} moved to position ${index + 1 + offset} of ${ingredients.length}`,
    }));
  };

  return { lastMove, movedRowRef, move };
}
