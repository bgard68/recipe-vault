// Sends an API request with the bearer token, the retry policy and one token refresh on a 401,
// and turns a failed response into an ApiError. Kept apart from recipesApi.ts (which reads
// Vite's import.meta.env and the MSAL sign-in state) so the 401 resend can be tested with a fake
// token source and a fake fetch.
import { ApiError } from '../utils/errors.ts';
import { fetchWithRetry, type RetryDependencies, type RetryRequestOptions } from './fetchWithRetry.ts';

export interface AuthenticatedFetchDependencies {
  /** Returns the bearer token, or null when signed out; forceRefresh skips the token cache. */
  getToken: (forceRefresh: boolean) => Promise<string | null>;
  /** Passed through to fetchWithRetry; tests replace fetch and sleep here. */
  retry?: RetryDependencies;
}

/**
 * Sends the request and returns the parsed JSON body. options.idempotencyKey, when given, goes
 * with every attempt, the resend after a 401 refresh included, so the server can tell all of
 * them apart from a new action.
 */
export async function authenticatedFetchJson<T>(
  url: string,
  init: RequestInit | undefined,
  options: RetryRequestOptions,
  deps: AuthenticatedFetchDependencies,
  retried = false
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }

  const token = await deps.getToken(retried);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  // Transient failures are retried inside fetchWithRetry, as retryPolicy.ts allows; a 401 is
  // returned as-is and handled just below, separately from those retries.
  const response = await fetchWithRetry(url, { ...init, headers }, options, deps.retry);

  // Automatically force a silent Entra token refresh once if the API returned 401.
  if (response.status === 401 && !retried && token) {
    // One resend with the fresh token, without a second round of retries. The options, and so
    // the idempotency key, are the same: it is still the same user action.
    return authenticatedFetchJson<T>(url, init, { ...options, maxAttempts: 1 }, deps, true);
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const err = (await response.json()) as { error?: string } | null;
      if (err?.error) message = err.error;
    } catch (err) {
      // response.json() throws SyntaxError when the error body is not JSON (for example a
      // gateway's HTML page) and TypeError when the body stream fails mid-read. The status-code
      // message set above is still thrown just below, so nothing is lost. Anything else is a
      // bug and is rethrown.
      if (!(err instanceof SyntaxError || err instanceof TypeError)) throw err;
    }
    throw new ApiError(message, response.status);
  }

  return (await response.json()) as T;
}
