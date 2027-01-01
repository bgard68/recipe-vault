// Recently deleted over HTTP: the recipes of the last 30 days that the signed-in user deleted. Only an
// account has it; the demo can only undo (deletedLocal.ts). To put a recipe back from the screen use
// useRecipeMutations' handleRestore, which comes here through recipesApi.ts and updates the list.
import type { DeletedRecipe, DeletedRecipeEntry, DeletedRecipeList, RestoredRecipe, RestoreLimit } from '../types/deletedRecipe';
import { ApiError, DamagedAnswerError, RequestTimeoutError } from '../utils/errors';
import { makeId } from '../utils/format';
import { mayHaveBeenSaved } from '../utils/importMessage';
import { RECIPE_LIMITS } from '../utils/pastedLimits';
import { API_BASE_URL } from './apiBaseUrl';
import { API_WAKE_BUDGET_MS } from './apiWakeup';
import { authenticatedFetch, authenticatedFetchBlob, type AuthenticatedFetchDependencies } from './authenticatedFetch';
import { captureApiSession, getCurrentSession } from './authSessionStore';
import { CONFIRM_DELETE_ALL_HEADER, CONFIRM_DELETE_ALL_VALUE } from './recipeRequests';
import { sanitizeRecipe } from './recipeSanitize';
import { currentApiDependencies, isDeletedId } from './recipesHttp';

/** The API did not put the recipe back, because a limit is reached. Nothing was changed. */
export class RestoreRefusedError extends ApiError {
  readonly limit: RestoreLimit;

  constructor(message: string, limit: RestoreLimit) {
    super(message, 422);
    this.name = 'RestoreRefusedError';
    this.limit = limit;
  }
}

/** The API says that the recipe is back, but what it sent is no recipe. */
class UnusableRestoreError extends Error {
  constructor() {
    super('The answer from the recipe service held no usable recipe. Please try again.');
    this.name = 'UnusableRestoreError';
  }
}

/** No answer came in time, or it could not be read. */
export function isAnswerUnusable(err: unknown): boolean {
  return err instanceof RequestTimeoutError || err instanceof SyntaxError || err instanceof UnusableRestoreError;
}

/**
 * True when nobody knows whether the recipe is back: also after a lost connection, a 502 to 504, or an
 * earlier attempt that may have worked. Trying again is safe, because the API puts a recipe back only once.
 */
export function isRestoreUnclear(err: unknown): boolean {
  return isAnswerUnusable(err) || mayHaveBeenSaved(err);
}

const LIST_URL = `${API_BASE_URL}/api/deleted-recipes`;

const entryUrl = (deletedId: string) => {
  if (!isDeletedId(deletedId)) throw new Error('This is not the ID of a deleted recipe.');
  return `${LIST_URL}/${encodeURIComponent(deletedId)}`;
};

/** What the requests go through. The demo and the local preview have no such list, and must send nothing. */
function accountApi(): AuthenticatedFetchDependencies {
  if (getCurrentSession()?.storage === 'browser-local') {
    throw new Error('Recently deleted needs an account.');
  }
  return currentApiDependencies();
}

/** The value as an object whose fields are still unknown; an empty one for anything else. */
const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? { ...value } : {};

const MAX_ID_LENGTH = 200;
const isRecipeId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= MAX_ID_LENGTH;

const MOST_DAYS = 30;

/** Without a usable number the last day: nobody must think that there is time when there is none. */
function daysLeftOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(MOST_DAYS, Math.max(1, Math.ceil(value)));
}

/**
 * Throws for an unusable entry rather than leaving it out: "Delete all" would delete a recipe that the user
 * was not shown.
 */
function toEntry(value: unknown): DeletedRecipeEntry {
  const { deletedId, recipeId, title, deletedAt, daysLeft } = fieldsOf(value);
  if (
    !isDeletedId(deletedId) ||
    !isRecipeId(recipeId) ||
    typeof title !== 'string' ||
    title.trim() === '' ||
    typeof deletedAt !== 'string' ||
    Number.isNaN(Date.parse(deletedAt))
  ) {
    throw new DamagedAnswerError('an entry of the list of deleted recipes was not usable');
  }
  return {
    deletedId,
    recipeId,
    title: title.trim().slice(0, RECIPE_LIMITS.MaxTitleLength),
    deletedAt,
    daysLeft: daysLeftOf(daysLeft),
  };
}

/** What can still be put back, newest first. */
export async function listDeletedRecipes(signal?: AbortSignal): Promise<DeletedRecipeList> {
  const { body } = await authenticatedFetch<unknown>(
    LIST_URL,
    { method: 'GET', cache: 'no-store' },
    { signal },
    accountApi()
  );
  const { recipes, full } = fieldsOf(body);
  if (!Array.isArray(recipes)) throw new DamagedAnswerError('the answer was not a list of deleted recipes');
  return { recipes: recipes.map(toEntry), full: full === true };
}

const isLimit = (value: unknown): value is RestoreLimit =>
  value === 'recipes' || value === 'storage' || value === 'photos';

/** The limit that a 422 names; undefined when it names none that is known. */
async function limitOf(refusal: Response): Promise<RestoreLimit | undefined> {
  try {
    const { code } = fieldsOf(await refusal.json());
    return isLimit(code) ? code : undefined;
  } catch (err) {
    // SyntaxError when the body is not JSON, TypeError when it broke off, a DOMException when the time for
    // the request is up. The refusal is then told by its status and message. Anything else is a bug and is
    // rethrown.
    if (err instanceof SyntaxError || err instanceof TypeError || err instanceof DOMException) return undefined;
    throw err;
  }
}

/**
 * Puts a recipe back into the account. Rejects with a RestoreRefusedError when a limit is reached, with a 404
 * ApiError when it is not there any more; see isRestoreUnclear for the rest. Repeating it is safe: the API
 * gives the same answer for a day and never makes a second recipe.
 */
export async function httpRestoreDeletedRecipe({ deletedId, recipeId }: DeletedRecipe): Promise<RestoredRecipe> {
  const url = `${entryUrl(deletedId)}/restore`;
  const deps = accountApi();
  const userId = getCurrentSession()?.userId ?? '';
  const isSessionCurrent = captureApiSession();
  // authenticatedFetch reads only the message of a refusal, not its code.
  let refusal: Response | undefined;
  const send = deps.retry?.fetch ?? ((to: string, init: RequestInit) => fetch(to, init));
  const keepRefusal = async (to: string, init: RequestInit) => {
    const response = await send(to, init);
    refusal = response.status === 422 ? response.clone() : undefined;
    return response;
  };
  try {
    const { body, etag } = await authenticatedFetch<unknown>(
      url,
      { method: 'POST', body: '{}' },
      // The key only tells the retry policy that this POST is safe to send again after a lost answer. The API
      // needs none here: the ID in the address does the same.
      { idempotencyKey: deletedId, isSessionCurrent },
      { ...deps, retry: { ...deps.retry, fetch: keepRefusal } }
    );
    const { recipe: sent, newId } = fieldsOf(body);
    const id = fieldsOf(sent).id;
    const ids = { userId, recipeId: () => makeId('recipe'), ingredientId: () => makeId('ing') };
    const recipe = isRecipeId(id) ? sanitizeRecipe(sent, ids, new Date().toISOString()) : null;
    if (!recipe) throw new UnusableRestoreError();
    return { recipe, etag, newId: newId === true || recipe.id !== recipeId };
  } catch (err) {
    const limit = err instanceof ApiError && err.status === 422 && refusal ? await limitOf(refusal) : undefined;
    if (err instanceof ApiError && limit) throw new RestoreRefusedError(err.message, limit);
    throw err;
  }
}

/** Sends a DELETE that is answered 204, with no body: read as a file, because that is not JSON. */
async function erase(url: string, headers?: Record<string, string>, attemptTimeoutMs?: number): Promise<void> {
  const { body } = await authenticatedFetchBlob(url, { method: 'DELETE', headers }, { attemptTimeoutMs }, accountApi());
  if (body.size > 0) throw new Error('The recipe service did not confirm that this was deleted. Please try again.');
}

/** Deletes it for good. Also fine when it is gone already. */
export async function removeDeletedRecipe(deletedId: string): Promise<void> {
  await erase(entryUrl(deletedId));
}

/**
 * Deletes all of them for good. After a failure some can be gone: read the list again. The API spreads a long
 * list out over time, which can take longer than an ordinary request may. It asks for the same confirmation as
 * "Delete my data", so that no "delete one" without an ID can do this.
 */
export async function emptyDeletedRecipes(): Promise<void> {
  await erase(LIST_URL, { [CONFIRM_DELETE_ALL_HEADER]: CONFIRM_DELETE_ALL_VALUE }, API_WAKE_BUDGET_MS);
}
