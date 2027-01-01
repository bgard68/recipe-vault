// The recipe API over HTTP: every call goes through authenticatedFetch (bearer token, retry
// policy, one refresh on a 401). recipesApi.ts picks this or recipesLocal.ts by storage mode.
import type { DeletedRecipe } from '../types/deletedRecipe';
import type { Recipe, RecipeInput } from '../types/recipe';
import { isExactly, type DataPart } from '../utils/deleteParts';
import { isAlreadyGone } from '../utils/errors';
import { API_BASE_URL } from './apiBaseUrl';
import { API_WAKE_BUDGET_MS } from './apiWakeup';
import {
  authenticatedFetch,
  type AuthenticatedFetchDependencies,
  type AuthenticatedRequestOptions,
  type FetchedJson,
} from './authenticatedFetch';
import { getApiBearerToken } from './authEntra';
import { captureApiSession } from './authSessionStore';
import {
  createRecipeRequest,
  deleteAllMyDataRequest,
  deleteRecipeRequest,
  getRecipeRequest,
  importRecipesRequest,
  updateRecipeRequest,
} from './recipeRequests';
import { loadAllRecipePages, recipeListUrl, type RecipeList, type RecipeListPage } from './recipeListPages';
import type { DeleteAllResult, VersionedRecipes } from './recipeResults';
import { parseEtagMap } from './recipeVersions';
import { resolveRetriedConflict, type VersionedRecipe } from './retriedConflict';
import type { SampleRestoreMode, SampleRestoreResult } from './sampleRestore';

const DEFAULT_API_DEPENDENCIES: AuthenticatedFetchDependencies = { getToken: getApiBearerToken };
let apiDependencies = DEFAULT_API_DEPENDENCIES;

/**
 * Test seam only: replaces the token source and the fetch the API calls go through, so a test
 * can drive the API calls end to end against a scripted server. Returns a function that puts the
 * real ones back. Production code never calls this.
 */
export function replaceApiDependenciesForTests(deps: AuthenticatedFetchDependencies): () => void {
  apiDependencies = deps;
  return () => {
    apiDependencies = DEFAULT_API_DEPENDENCIES;
  };
}

/** What deletedRecipesApi.ts sends its requests through too, so that one test seam covers both. */
export const currentApiDependencies = (): AuthenticatedFetchDependencies => apiDependencies;

const DELETED_ID = /^deleted-[0-9a-f]{64}$/;

/** Whether this is an ID that the API gives to a deleted recipe it keeps. */
export function isDeletedId(value: unknown): value is string {
  return typeof value === 'string' && DELETED_ID.test(value);
}

// Stays async (it was before the token and 401 logic moved to authenticatedFetch.ts) so anything
// that throws here reaches callers as a rejection, like every other API call.
async function fetchVersioned<T>(
  url: string,
  init?: RequestInit,
  options: AuthenticatedRequestOptions = {}
): Promise<FetchedJson<T>> {
  return await authenticatedFetch<T>(url, init, options, apiDependencies);
}

async function fetchJson<T>(url: string, init?: RequestInit, options: AuthenticatedRequestOptions = {}): Promise<T> {
  return (await fetchVersioned<T>(url, init, options)).body;
}

/**
 * Every page of the signed-in user's recipes, merged (see recipeListPages.ts). The signal
 * aborts the request in flight and any wait between retries; the abort reason is thrown. Every
 * page is read in the session the load started in, so a list never mixes two people's recipes.
 */
export async function httpLoadRecipes(signal?: AbortSignal): Promise<RecipeList> {
  const options = { signal, isSessionCurrent: captureApiSession() };
  return await loadAllRecipePages((continuation) =>
    fetchJson<RecipeListPage>(recipeListUrl(API_BASE_URL, continuation), { method: 'GET' }, options)
  );
}

/** `followUp` ties the read to an update that came before it (see httpUpdateRecipe). */
export async function httpGetRecipe(
  id: string,
  followUp: Pick<AuthenticatedRequestOptions, 'isSessionCurrent' | 'followsWrite'> = {}
): Promise<VersionedRecipe> {
  const { url, init, options } = getRecipeRequest(API_BASE_URL, id);
  const { body, etag } = await fetchVersioned<Recipe>(url, init, { ...options, ...followUp });
  return { recipe: body, etag };
}

export async function httpCreateRecipe(input: RecipeInput, idempotencyKey: string): Promise<VersionedRecipe> {
  const { url, init, options } = createRecipeRequest(API_BASE_URL, input, idempotencyKey);
  const { body, etag } = await fetchVersioned<Recipe>(url, init, options);
  return { recipe: body, etag };
}

/** A 412 caused only by our own retried attempt is not a conflict (see retriedConflict.ts). */
export async function httpUpdateRecipe(
  id: string,
  input: Partial<RecipeInput>,
  ifMatch: string | undefined
): Promise<VersionedRecipe> {
  const { url, init, options } = updateRecipeRequest(API_BASE_URL, id, input, ifMatch);
  const isSessionCurrent = captureApiSession();
  try {
    const { body, etag } = await fetchVersioned<Recipe>(url, init, { ...options, isSessionCurrent });
    return { recipe: body, etag };
  } catch (err) {
    const ours = await resolveRetriedConflict(err, input, () =>
      httpGetRecipe(id, { isSessionCurrent, followsWrite: true })
    );
    if (ours) return ours;
    throw err;
  }
}

/**
 * Asks for a delete that can be undone; the API refuses it (409) while it cannot keep the recipe. Undefined
 * when the recipe is deleted but the answer does not say what to undo.
 */
export async function httpDeleteRecipe(id: string, ifMatch: string | undefined): Promise<DeletedRecipe | undefined> {
  const { url, init, options } = deleteRecipeRequest(API_BASE_URL, id, ifMatch);
  try {
    const answer = await fetchJson<{ deletedId?: unknown } | null>(`${url}?undo=true`, init, options);
    const deletedId = answer?.deletedId;
    return isDeletedId(deletedId) ? { deletedId, recipeId: id } : undefined;
  } catch (err) {
    // A 404 on a resent DELETE is our own earlier attempt, deleted before its answer was lost:
    // a success. That holds only when an earlier attempt could have reached the endpoint (no
    // answer, or a 502/503/504). After a 429 the rate limiter refused the attempt before the
    // endpoint ran, so the recipe was deleted elsewhere, as on a first attempt: rethrown, as is
    // everything else.
    if (!isAlreadyGone(err) || !err.earlierAttemptMayHaveApplied) throw err;
    return undefined;
  }
}

/** The signal aborts the request in flight and any wait between retries; its reason is thrown. */
export async function httpImportRecipes(
  inputs: RecipeInput[],
  idempotencyKey: string,
  signal?: AbortSignal
): Promise<VersionedRecipes> {
  const { url, init, options } = importRecipesRequest(API_BASE_URL, inputs, idempotencyKey);
  const result = await fetchJson<{ importedCount: number; recipes: Recipe[]; etags?: unknown }>(url, init, {
    ...options,
    signal,
  });
  return { recipes: result.recipes, etags: parseEtagMap(result.etags) };
}

export async function httpRestoreSampleRecipes(
  mode: SampleRestoreMode
): Promise<SampleRestoreResult & VersionedRecipes> {
  const result = await fetchJson<SampleRestoreResult & { etags?: unknown }>(
    `${API_BASE_URL}/api/recipes/samples/restore`,
    { method: 'POST', body: JSON.stringify({ mode }) },
    // An unkeyed POST is never resent after a timeout (it might have been applied), so its one
    // attempt gets the whole time the API may need to wake up, not a single attempt's share.
    { attemptTimeoutMs: API_WAKE_BUDGET_MS }
  );
  return { ...result, etags: parseEtagMap(result.etags) };
}

/**
 * DELETE /api/me/data: the chosen parts of the signed-in user's data. The count, of recipes, is
 * reported only when it is the whole run: after a resend (a timeout, a dropped answer, a 429 or
 * 503 part-way) the server's count is only what the last attempt deleted, so it is reported as
 * unknown. Resolves only when the answer names exactly the chosen parts as deleted, so callers may
 * empty those on screen; any other answer is an error.
 */
export async function httpDeleteAllMyData(parts: readonly DataPart[]): Promise<DeleteAllResult> {
  const { url, init, options } = deleteAllMyDataRequest(API_BASE_URL, parts);
  let resent = false;
  const result = await fetchJson<{ deletedCount?: unknown; deletedParts?: unknown }>(url, init, {
    ...options,
    onResend: (failed) => {
      resent = true;
      options.onResend?.(failed);
    },
  });
  if (!isExactly(parts, result.deletedParts)) {
    throw new Error('The recipe service did not confirm what was deleted. Reload the page and check what is left.');
  }
  // Untrusted input: a count that is not a whole number is reported as unknown, not shown.
  const count = result.deletedCount;
  const valid = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
  return { deletedCount: valid && !resent ? count : null };
}
