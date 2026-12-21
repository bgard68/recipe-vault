import type { Ingredient } from '../types/recipe';
import { makeId } from './format';

/** A blank ingredient row with a fresh id, for the recipe form's ingredient editor. */
export const emptyIngredient = (): Ingredient => ({
  id: makeId('ing'),
  amount: '',
  unit: '',
  item: '',
});
