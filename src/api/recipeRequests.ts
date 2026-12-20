// The keyed POSTs that create data, built as plain values. Kept apart from recipesApi.ts (which
// reads Vite's import.meta.env and the MSAL sign-in state) so a test can check that each one
// carries its idempotency key.
import type { RecipeInput } from '../types/recipe.ts';
import type { RetryRequestOptions } from './fetchWithRetry.ts';

export interface ApiRequest {
  url: string;
  init: RequestInit;
  options: RetryRequestOptions;
}

/** POST /api/recipes for one new recipe. */
export function createRecipeRequest(baseUrl: string, input: RecipeInput, idempotencyKey: string): ApiRequest {
  return {
    url: `${baseUrl}/api/recipes`,
    init: { method: 'POST', body: JSON.stringify(input) },
    options: { idempotencyKey },
  };
}

/** POST /api/recipes/import for a backup's recipes. */
export function importRecipesRequest(baseUrl: string, inputs: RecipeInput[], idempotencyKey: string): ApiRequest {
  return {
    url: `${baseUrl}/api/recipes/import`,
    init: { method: 'POST', body: JSON.stringify({ recipes: inputs }) },
    options: { idempotencyKey },
  };
}
