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
  createdAt: string;
  updatedAt: string;
}

export interface RecipeInput {
  title: string;
  description?: string;
  category?: RecipeCategory;
  difficulty?: RecipeDifficulty;
  prepTime?: number;
  cookTime?: number;
  servings?: number;
  rating?: number;
  favorite?: boolean;
  tags?: string[];
  ingredients?: Ingredient[];
  steps?: string[];
  notes?: string;
  imageUrl?: string;
  sourceUrl?: string;
}

export interface ClientUser {
  userId: string;
  email: string;
  displayName: string;
  identityProvider: 'entra-external-id' | 'swa' | 'local-dev' | 'none';
  tokenExpiresAt?: string;
  isAuthenticated: boolean;
}
