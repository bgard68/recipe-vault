import type { Ingredient } from '../types/recipe';
import { emptyIngredient } from './emptyIngredient';
import { makeId } from './format';

/*
 * The recipe form's editable list rows. Each row carries a `rowKey` that lives only in the
 * form: React keys the row's inputs by it, so removing a middle row removes that row's inputs
 * instead of shifting the next row's text into them (with its focus, caret and IME state).
 * The key cannot be the list index, or the text, and for ingredients not the stored `id`
 * either: ids come from saved or imported data and are not guaranteed unique. The row key is
 * never sent: buildRecipeInput copies only the recipe fields.
 */

/** A direction step in the form. */
export interface StepRow {
  rowKey: string;
  text: string;
}

/** An ingredient in the form: the stored ingredient, id included, plus its row key. */
export interface IngredientRow extends Ingredient {
  rowKey: string;
}

const newRowKey = () => makeId('row');

export const stepRow = (text = ''): StepRow => ({ rowKey: newRowKey(), text });

export const toStepRows = (steps: readonly string[]): StepRow[] =>
  steps.length ? steps.map((text) => stepRow(text)) : [stepRow()];

export const stepTexts = (rows: readonly StepRow[]): string[] => rows.map((row) => row.text);

export const ingredientRow = (ingredient: Ingredient = emptyIngredient()): IngredientRow => ({
  ...ingredient,
  rowKey: newRowKey(),
});

export const toIngredientRows = (ingredients: readonly Ingredient[]): IngredientRow[] =>
  ingredients.length ? ingredients.map((i) => ingredientRow(i)) : [ingredientRow()];

/** The rows with one of them moved a place up (-1) or down (1); unchanged if it cannot move. */
export function moveRow<T extends { rowKey: string }>(rows: T[], rowKey: string, offset: -1 | 1): T[] {
  const from = rows.findIndex((row) => row.rowKey === rowKey);
  const to = from + offset;
  if (from === -1 || to < 0 || to >= rows.length) return rows;
  const moved = [...rows];
  [moved[from], moved[to]] = [moved[to], moved[from]];
  return moved;
}
