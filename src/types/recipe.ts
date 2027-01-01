export type RecipeCategory =
  | 'Breakfast'
  | 'Lunch'
  | 'Dinner'
  | 'Dessert'
  | 'Snack'
  | 'Drink'
  | 'Baking'
  | 'Side';

export type RecipeDifficulty = 'Easy' | 'Medium' | 'Hard';

export const RECIPE_CATEGORIES: RecipeCategory[] = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Dessert',
  'Snack',
  'Drink',
  'Baking',
  'Side',
];

export const RECIPE_DIFFICULTIES: RecipeDifficulty[] = ['Easy', 'Medium', 'Hard'];

export interface Ingredient {
  id: string;
  amount: string;
  unit: string;
  item: string;
}

export interface Recipe {
  id: string;
  userId: string;
  title: string;
  description: string;
  category: RecipeCategory;
  difficulty: RecipeDifficulty;
  prepTime: number;
  cookTime: number;
  servings: number;
  rating: number;
  favorite: boolean;
  tags: string[];
  ingredients: Ingredient[];
  steps: string[];
  notes: string;
  imageUrl?: string;
  sourceUrl?: string;
  /** Names the user's own picture (photosApi.ts); missing without one. The API alone sets it, so it is not in RecipeInput. */
  photo?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RecipeInput {
  title: string;
  description: string;
  category: RecipeCategory;
  difficulty: RecipeDifficulty;
  prepTime: number;
  cookTime: number;
  servings: number;
  rating: number;
  favorite: boolean;
  tags: string[];
  ingredients: Ingredient[];
  steps: string[];
  notes: string;
  imageUrl?: string;
  sourceUrl?: string;
}

/** The API's own names for its store (StorageBackends), and 'browser-local', which has no API behind it. */
export type StorageMode = 'cosmos' | 'postgres' | 'local-file' | 'browser-local';

export type AuthProviderKind = 'entra-external-id' | 'local-preview';

export interface AuthSessionState {
  userId: string;
  email: string;
  displayName: string;
  provider: AuthProviderKind;
  storage: StorageMode;
  tokenExpiresAt: string | null;
}

export type SortOption = 'updated' | 'title' | 'quickest' | 'rating';
