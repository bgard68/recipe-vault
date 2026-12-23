// The meal plan, the shopping list and shared recipes: the shapes the API and the web app agree on.
import type { Ingredient, RecipeCategory, RecipeDifficulty } from './recipe';

/**
 * The API's limits (KitchenRules.cs); a longer list or text is refused with a 400.
 * test/apiLimits.test.mjs reads that file and fails when a number here differs.
 */
export const KITCHEN_LIMITS = {
  planEntries: 200,
  shoppingItems: 300,
  titleLength: 200,
  // As long as a recipe's own ingredient fields, so any ingredient fits on the list.
  itemLength: 300,
  amountLength: 300,
  unitLength: 300,
  sources: 10,
} as const;

/** One recipe planned for one day. */
export interface MealPlanEntry {
  id: string;
  /** The calendar day, as YYYY-MM-DD, with no time zone. */
  date: string;
  recipeId: string;
  /** The recipe's title when it was planned, still shown if the recipe is deleted. */
  title: string;
  servings: number;
}

export interface MealPlan {
  entries: MealPlanEntry[];
}

export interface ShoppingItem {
  id: string;
  /** Plain text, as an ingredient's: '' when there is none. */
  amount: string;
  unit: string;
  item: string;
  checked: boolean;
  /** The titles of the recipes it is for; empty for an item typed by hand. */
  sources: string[];
}

export interface ShoppingList {
  items: ShoppingItem[];
}

/**
 * One per-user document as a view sees it. `update` takes a function of the current value, not a
 * new value: after a conflict with another tab or device it is applied again to their version, so
 * neither side's change is lost.
 */
export interface UserDocument<T> {
  value: T;
  status: 'loading' | 'ready' | 'failed';
  /** True while a change has not reached the store yet. */
  saving: boolean;
  /** What went wrong with the last load or save, for the user; null when nothing did. */
  problem: string | null;
  update: (change: (current: T) => T) => void;
  reload: () => void;
}

/** What anyone with the link sees: no owner, rating, favorite mark or chef's notes. */
export interface SharedRecipe {
  title: string;
  description: string;
  category: RecipeCategory;
  difficulty: RecipeDifficulty;
  prepTime: number;
  cookTime: number;
  servings: number;
  tags: string[];
  ingredients: Ingredient[];
  steps: string[];
  imageUrl?: string;
  sourceUrl?: string;
}
