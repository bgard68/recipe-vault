// Recipe sharing over HTTP: the owner's calls (signed in) and the one call the shared page makes
// (no sign-in). This module must not import MSAL, or authEntra.ts, which does: the shared page
// loads it. The owner's token source is passed in instead (see useShareLink.ts).
import type { SharedRecipe } from '../types/kitchen';
import { anySignal } from '../utils/anySignal';
import { ApiError, isDomException, SignInNotRenewedError } from '../utils/errors';
import { RECIPE_LIMITS } from '../utils/pastedLimits';
import { isReportAddress, isShareToken } from '../utils/shareLink';
import { API_BASE_URL } from './apiBaseUrl';
import { API_PROBE_TIMEOUT_MS, API_WAKE_BUDGET_MS, waitForApi } from './apiWakeup';
import {
  authenticatedFetchJson,
  type AuthenticatedFetchDependencies,
  type AuthenticatedRequestOptions,
} from './authenticatedFetch';
import { abortableSleep } from './fetchWithRetry';
import { sanitizeRecipe } from './recipeSanitize';
import { isLongWait, parseRetryAfterMs } from './retryPolicy';

type OwnerOptions = Pick<AuthenticatedRequestOptions, 'isSessionCurrent' | 'signal' | 'maxAttempts'>;

const shareUrl = (recipeId: string) => `${API_BASE_URL}/api/recipes/${encodeURIComponent(recipeId)}/share`;

/** Whether the recipe is shared now. Throws when the answer does not say. */
export async function getShareState(
  recipeId: string,
  options: OwnerOptions,
  deps: AuthenticatedFetchDependencies
): Promise<boolean> {
  const body = await authenticatedFetchJson<{ shared?: unknown } | null>(
    shareUrl(recipeId),
    { method: 'GET', cache: 'no-store' },
    options,
    deps
  );
  if (typeof body?.shared !== 'boolean') throw new Error('The answer did not say whether the recipe is shared.');
  return body.shared;
}

/** Turns sharing on with a new token, which replaces an earlier link. Returns the token. */
export async function createShare(
  recipeId: string,
  options: OwnerOptions,
  deps: AuthenticatedFetchDependencies
): Promise<string> {
  const body = await authenticatedFetchJson<{ token?: unknown } | null>(
    shareUrl(recipeId),
    { method: 'POST' },
    // Never resent after a timeout (a second token would replace the first), so its one attempt
    // gets the whole time the API may need to wake up, as for the samples restore.
    { ...options, attemptTimeoutMs: API_WAKE_BUDGET_MS },
    deps
  );
  if (!isShareToken(body?.token)) throw new Error('The answer held no usable link.');
  return body.token;
}

/** Turns sharing of one recipe off. */
export function stopShare(
  recipeId: string,
  options: OwnerOptions,
  deps: AuthenticatedFetchDependencies
): Promise<void> {
  return deleteShares(shareUrl(recipeId), options, deps);
}

/**
 * Turns sharing of every recipe off. Safe to repeat. A failure may come after some links have
 * already stopped: the server ends them one at a time.
 */
export function stopAllShares(options: OwnerOptions, deps: AuthenticatedFetchDependencies): Promise<void> {
  return deleteShares(`${API_BASE_URL}/api/shares`, options, deps);
}

/** Resolves only when the server answered 204, which is what says that sharing is off. */
async function deleteShares(
  url: string,
  options: OwnerOptions,
  deps: AuthenticatedFetchDependencies
): Promise<void> {
  const send = deps.retry?.fetch ?? ((address: string, init: RequestInit) => fetch(address, init));
  let confirmed = false;
  await authenticatedFetchJson<unknown>(url, { method: 'DELETE' }, options, {
    ...deps,
    retry: {
      ...deps.retry,
      // authenticatedFetch reads a JSON body from every success, and a 204 has none.
      fetch: async (address, init) => {
        const response = await send(address, init);
        if (response.status !== 204) return response;
        confirmed = true;
        return new Response('null', { status: 200 });
      },
    },
  });
  if (!confirmed) throw new Error('The answer did not confirm that sharing is off.');
}

/** What the shared page can show for a link. */
export type SharedRecipeAnswer =
  | { kind: 'found'; recipe: SharedRecipe; reportEmail: string }
  /** The API says that the link does not work. */
  | { kind: 'gone' }
  /** Too many requests from this address. */
  | { kind: 'busy' }
  /** The API sends no more shared recipes today. */
  | { kind: 'used-up' }
  | { kind: 'failed' };

interface ReadSharedOptions {
  signal: AbortSignal;
  /** Called once when the first try found no working API, which may be starting. */
  onWaiting?: () => void;
  /** Replaceable for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Reads a shared recipe, trying for up to about 90 seconds while the API starts. Reading changes
 * nothing, so this POST is safe to repeat. Sends nothing for a malformed token. Rejects with the
 * signal's reason when aborted.
 */
export async function readSharedRecipe(token: string, options: ReadSharedOptions): Promise<SharedRecipeAnswer> {
  if (!isShareToken(token)) return { kind: 'gone' };
  const { signal, onWaiting, sleep = abortableSleep } = options;
  const answer = await waitForApi({
    probe: () => requestSharedRecipe(token, signal),
    isAvailable: (result) => result !== null,
    onWaiting,
    sleep: (ms) => sleep(ms, signal),
  });
  return answer ?? { kind: 'failed' };
}

const STARTING_STATUSES = new Set([502, 503, 504]);

/** One try; null means that the API is not answering yet. */
async function requestSharedRecipe(token: string, signal: AbortSignal): Promise<SharedRecipeAnswer | null> {
  signal.throwIfAborted();
  // Outside the try: a TypeError from making the signal would be a bug, but below it would pass for
  // a network failure and be tried again for 90 seconds.
  const attemptSignal = anySignal([signal, AbortSignal.timeout(API_PROBE_TIMEOUT_MS)]);
  try {
    const response = await fetch(`${API_BASE_URL}/api/shared`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      // The token goes to this address only, never on to one the answer names.
      redirect: 'error',
      signal: attemptSignal,
    });
    if (STARTING_STATUSES.has(response.status)) return null;
    if (response.status === 429) {
      return { kind: isLongWait(parseRetryAfterMs(response.headers.get('Retry-After'))) ? 'used-up' : 'busy' };
    }
    const isJson = (response.headers.get('Content-Type') ?? '').includes('application/json');
    // A 404 page from anything but the API says nothing about the link.
    if (response.status === 404 && isJson) return { kind: 'gone' };
    if (!response.ok || !isJson) return { kind: 'failed' };
    const text = await response.text().catch((err: unknown) => {
      // The answer broke off part-way, so the API is running: not a start-up to wait for, and each
      // new try would use up more of the day's traffic. The person can press "Try again".
      if (err instanceof TypeError) return null;
      throw err;
    });
    if (text === null) return { kind: 'failed' };
    const body = parseBounded(text) as { recipe?: unknown; reportEmail?: unknown } | null;
    const recipe = toSharedRecipe(body?.recipe);
    // A recipe that cannot be reported is not shown.
    if (!recipe || !isReportAddress(body?.reportEmail)) return { kind: 'failed' };
    return { kind: 'found', recipe, reportEmail: body.reportEmail };
  } catch (err) {
    if (signal.aborted) throw err;
    // JSON.parse throws SyntaxError: the API answered, but with something unreadable.
    if (err instanceof SyntaxError) return { kind: 'failed' };
    // fetch rejects with TypeError when no answer came, and with TimeoutError after the limit
    // above. Both can mean that the API is starting, so waitForApi tries again. Anything else is
    // a bug and is rethrown.
    if (err instanceof TypeError || isDomException(err, 'TimeoutError')) return null;
    throw err;
  }
}

/** Above the largest recipe RECIPE_LIMITS allows, even with every character escaped. */
const MAX_ANSWER_LENGTH = 4 * 1024 * 1024;

function parseBounded(text: string): unknown {
  return text.length > MAX_ANSWER_LENGTH ? null : (JSON.parse(text) as unknown);
}

const tooMany = (value: unknown, max: number) => Array.isArray(value) && value.length > max;

/**
 * The recipe from an untrusted answer, with every field of its type and only the fields a shared
 * recipe has, or null when it is not usable. One over the API's limits is refused rather than
 * cut: a recipe with steps missing would be wrong without saying so.
 */
export function toSharedRecipe(value: unknown): SharedRecipe | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  // Checked first, so that a huge list is not worked through.
  if (
    tooMany(raw.steps, RECIPE_LIMITS.MaxSteps) ||
    tooMany(raw.ingredients, RECIPE_LIMITS.MaxIngredients) ||
    tooMany(raw.tags, 100)
  ) {
    return null;
  }
  const clean = sanitizeRecipe(raw, { recipeId: () => '', ingredientId: () => '', userId: '' }, '');
  if (!clean) return null;
  const { title, description, category, difficulty, prepTime, cookTime, servings, tags, ingredients, steps } = clean;
  const fits =
    title.length <= RECIPE_LIMITS.MaxTitleLength &&
    description.length <= RECIPE_LIMITS.MaxDescriptionLength &&
    tags.every((tag) => tag.length <= RECIPE_LIMITS.MaxTagLength) &&
    steps.every((step) => step.length <= RECIPE_LIMITS.MaxStepLength) &&
    ingredients.every((ing) =>
      [ing.id, ing.amount, ing.unit, ing.item].every((field) => field.length <= RECIPE_LIMITS.MaxIngredientFieldLength)
    );
  if (!fits) return null;
  const url = (link: string | undefined) => (link && link.length <= RECIPE_LIMITS.MaxUrlLength ? link : undefined);
  return {
    title,
    description,
    category,
    difficulty,
    prepTime,
    cookTime,
    servings,
    tags,
    ingredients,
    steps,
    imageUrl: url(clean.imageUrl),
    sourceUrl: url(clean.sourceUrl),
  };
}

/**
 * The API refused the request before doing anything, or the user went back before it was sent (see
 * SignInNotRenewedError), so what was true before still is. Not when the
 * retry policy had sent it before: that attempt may have done some of its work, even one answered
 * 429, because the store can throttle these requests after a link has ended (see shouldRetry). That
 * is why this asks `retried` and not `earlierAttemptMayHaveApplied`, which leaves a 429 out. The
 * resend after a 401 does not count as `retried`: a 401 did nothing.
 */
export function wasRefused(err: unknown): boolean {
  if (err instanceof SignInNotRenewedError) return !err.mayHaveApplied;
  return err instanceof ApiError && [400, 401, 403].includes(err.status) && !err.retried;
}

/**
 * Another request was changing the same recipe's sharing at that moment, so this one made no link.
 * The earlier link may have stopped: the API ends it before the step that found the other request.
 */
export function wasOvertaken(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}
