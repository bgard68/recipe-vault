// The recipe requests, built as plain values: the keyed POSTs that create data and the
// conditional PUT and DELETE. Kept apart from recipesApi.ts (which reads Vite's import.meta.env
// and the MSAL sign-in state) so a test can check that each POST carries its idempotency key and
// each write its If-Match.
import type { RecipeInput } from '../types/recipe.ts';
import { checkedParts, type DataPart } from '../utils/deleteParts.ts';
import { API_WAKE_BUDGET_MS } from './apiWakeup.ts';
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

function recipeUrl(baseUrl: string, id: string): string {
  return `${baseUrl}/api/recipes/${encodeURIComponent(id)}`;
}

// If-Match makes the write conditional: the API answers 412 when the recipe's version is no
// longer ifMatch, instead of overwriting someone else's change. When no version is known (an
// older API that sends none, or browser-preview data) the header is left off and the write is
// unconditional, as it always was: refusing every write would be worse than the old behaviour.
function conditionalHeaders(ifMatch: string | undefined): HeadersInit | undefined {
  return ifMatch ? { 'If-Match': ifMatch } : undefined;
}

/** PUT /api/recipes/{id}, conditional on ifMatch when a version is known. */
export function updateRecipeRequest(
  baseUrl: string,
  id: string,
  input: Partial<RecipeInput>,
  ifMatch: string | undefined
): ApiRequest {
  return {
    url: recipeUrl(baseUrl, id),
    init: { method: 'PUT', body: JSON.stringify(input), headers: conditionalHeaders(ifMatch) },
    options: {},
  };
}

/** DELETE /api/recipes/{id}, conditional on ifMatch when a version is known. */
export function deleteRecipeRequest(baseUrl: string, id: string, ifMatch: string | undefined): ApiRequest {
  return {
    url: recipeUrl(baseUrl, id),
    init: { method: 'DELETE', headers: conditionalHeaders(ifMatch) },
    options: {},
  };
}

/** GET /api/recipes/{id}: the recipe as stored now, with its version. */
export function getRecipeRequest(baseUrl: string, id: string): ApiRequest {
  return { url: recipeUrl(baseUrl, id), init: { method: 'GET' }, options: {} };
}

/**
 * The header DELETE /api/me/data requires, and its value for a request with `parts`. An older API
 * ignores `parts` and would delete the recipes of someone who chose only the shopping list; it
 * accepts only its own value, 'delete-all-my-recipes', and so refuses this one.
 */
export const CONFIRM_DELETE_ALL_HEADER = 'X-Confirm-Delete-All';
export const CONFIRM_DELETE_ALL_VALUE = 'delete-chosen-data';

/**
 * DELETE /api/me/data: the chosen parts of the signed-in user's data; throws when none is chosen.
 * The confirmation header keeps a stray or forged DELETE from wiping an account. DELETE is
 * idempotent, so a resend after a dropped answer is safe; it deletes whatever is left (usually
 * nothing).
 *
 * The server deletes one recipe at a time, so a large account takes a while. Each attempt gets
 * the whole wake-up budget rather than the usual 30 s: an attempt cut off by the client may stop or
 * go on there; the resend deletes what is left, and reports only that.
 */
export function deleteAllMyDataRequest(baseUrl: string, parts: readonly DataPart[]): ApiRequest {
  return {
    url: `${baseUrl}/api/me/data?parts=${checkedParts(parts).join(',')}`,
    init: { method: 'DELETE', headers: { [CONFIRM_DELETE_ALL_HEADER]: CONFIRM_DELETE_ALL_VALUE } },
    options: { attemptTimeoutMs: API_WAKE_BUDGET_MS },
  };
}

/**
 * The longest Retry-After an import waits out: the whole one-minute window of the API's import
 * rate limit (RateLimitingSetup.cs, 10 a minute). A big backup is sent as many imports, so it can
 * use up the window; giving up after the usual 10 s would leave it half imported.
 */
export const IMPORT_MAX_RETRY_AFTER_MS = 60_000;

/** POST /api/recipes/import for up to MAX_IMPORT_RECIPES of a backup's recipes (importPlan.ts). */
export function importRecipesRequest(baseUrl: string, inputs: RecipeInput[], idempotencyKey: string): ApiRequest {
  return {
    url: `${baseUrl}/api/recipes/import`,
    init: { method: 'POST', body: JSON.stringify({ recipes: inputs }) },
    options: { idempotencyKey, maxRetryAfterMs: IMPORT_MAX_RETRY_AFTER_MS },
  };
}
