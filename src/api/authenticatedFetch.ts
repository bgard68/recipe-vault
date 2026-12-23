// Sends an API request with the bearer token, the retry policy and one token refresh on a 401,
// and turns a failed response into an ApiError. Kept apart from recipesApi.ts (which reads
// Vite's import.meta.env and the MSAL sign-in state) so the 401 resend can be tested with a fake
// token source and a fake fetch.
//
// A request belongs to the session it started in: it is never sent, or sent again, under another
// one. getToken answers for whoever is signed in when it is called, so a request held up over a
// sign-out and a sign-in would otherwise act on the next person's recipes.
import {
  ApiError,
  DamagedAnswerError,
  isDomException,
  RequestTimeoutError,
  SessionChangedError,
  SignInNotRenewedError,
} from '../utils/errors.ts';
import { captureApiSession } from './authSessionStore.ts';
import { fetchWithRetry, type RetryDependencies, type RetryRequestOptions } from './fetchWithRetry.ts';
import { API_ATTEMPT_TIMEOUT_MS, mayHaveReachedEndpoint, parseRetryAfterMs } from './retryPolicy.ts';

export interface AuthenticatedFetchDependencies {
  /** Returns the bearer token, or null when signed out; forceRefresh skips the token cache. */
  getToken: (forceRefresh: boolean) => Promise<string | null>;
  /** Passed through to fetchWithRetry; tests replace fetch and sleep here. */
  retry?: RetryDependencies;
}

export interface AuthenticatedRequestOptions extends RetryRequestOptions {
  /**
   * The session this request belongs to (captureApiSession), for a request that continues an
   * earlier one. Unset: the session current when the call is made.
   */
  isSessionCurrent?: () => boolean;
  /** This request follows up a write that may have been saved; a refusal must not deny that. */
  followsWrite?: boolean;
}

/** A successful response's parsed body and its entity tag (null when it sent none). */
export interface FetchedJson<T> {
  body: T;
  etag: string | null;
}

/**
 * Sends the request and returns the parsed JSON body. options.idempotencyKey, when given, goes
 * with every attempt, the resend after a 401 refresh included, so the server can tell all of
 * them apart from a new action.
 */
export async function authenticatedFetchJson<T>(
  url: string,
  init: RequestInit | undefined,
  options: AuthenticatedRequestOptions,
  deps: AuthenticatedFetchDependencies
): Promise<T> {
  return (await authenticatedFetch<T>(url, init, options, deps)).body;
}

/**
 * As authenticatedFetchJson, but also returns the response's ETag header, as given by
 * parseEtag. A failed response throws an ApiError that carries the failure's ETag (on a 412,
 * the current version) and whether the request had been resent by the retry policy. Throws a
 * SessionChangedError, and sends nothing more, once the session it belongs to has ended.
 */
export async function authenticatedFetch<T>(
  url: string,
  init: RequestInit | undefined,
  options: AuthenticatedRequestOptions,
  deps: AuthenticatedFetchDependencies
): Promise<FetchedJson<T>> {
  return await startAuthenticated(url, init, options, deps, async (response) => (await response.json()) as T);
}

/**
 * As authenticatedFetch, for an answer that is a file and not JSON (a recipe's picture). Everything
 * else is the same: a failure still has its JSON error, and a file that broke off is a
 * DamagedAnswerError. The caller checks what the bytes are.
 */
export async function authenticatedFetchBlob(
  url: string,
  init: RequestInit | undefined,
  options: AuthenticatedRequestOptions,
  deps: AuthenticatedFetchDependencies
): Promise<FetchedJson<Blob>> {
  return await startAuthenticated(url, init, options, deps, (response) => response.blob());
}

/** Reads the body of a successful response. */
type ReadBody<T> = (response: Response) => Promise<T>;

async function startAuthenticated<T>(
  url: string,
  init: RequestInit | undefined,
  options: AuthenticatedRequestOptions,
  deps: AuthenticatedFetchDependencies,
  readBody: ReadBody<T>
): Promise<FetchedJson<T>> {
  const isSessionCurrent = options.isSessionCurrent ?? captureApiSession();
  return await sendAuthenticated<T>(url, init, { ...options, isSessionCurrent }, deps, readBody, false, {
    resent: false,
    mayHaveApplied: false,
  });
}

/** What the attempts before the resend after a 401 did. */
interface EarlierAttempts {
  /**
   * The call before the 401 had already sent the request more than once. An attempt before the
   * 401 may have timed out after being saved, so a 412 on the resend can still be caused by our
   * own write; ApiError.retried must say so.
   */
  resent: boolean;
  /** One of those attempts may have reached the endpoint (see mayHaveReachedEndpoint). */
  mayHaveApplied: boolean;
}

/** refreshed: this is the one resend after a 401, with a freshly fetched token. */
async function sendAuthenticated<T>(
  url: string,
  init: RequestInit | undefined,
  options: AuthenticatedRequestOptions & { isSessionCurrent: () => boolean },
  deps: AuthenticatedFetchDependencies,
  readBody: ReadBody<T>,
  refreshed: boolean,
  before: EarlierAttempts
): Promise<FetchedJson<T>> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }

  // Attempts of this call; `before` carries what they did across the resend after a 401.
  let attempts = 0;
  let mayHaveApplied = before.mayHaveApplied;
  const isRead = ['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase());

  /** Whether a request that is stopped now may have done some of its work already. */
  const mayBePartlyDone = () => {
    // Only an attempt answered 401 is known to have done nothing. Even a 429 does not prove it:
    // delete-all can be throttled part-way through (see shouldRetry).
    const sentBefore = before.resent || attempts > 0;
    return Boolean(options.followsWrite) || (sentBefore && !isRead);
  };

  // The one place a request is refused because its session ended. Run before a token is asked
  // for (it would be the next person's) and, by fetchWithRetry, before every attempt.
  const assertSameSession = (cause?: unknown) => {
    if (options.isSessionCurrent()) return;
    // An aborted caller expects its own abort reason, whatever else happened meanwhile.
    options.signal?.throwIfAborted();
    throw new SessionChangedError(mayBePartlyDone(), cause);
  };

  assertSameSession();
  let token: string | null;
  try {
    token = await deps.getToken(refreshed);
  } catch (err) {
    // getToken rejects when the session ended while it waited, when the user went back instead of
    // renewing the sign-in, or when renewal failed. In the first two cases the error thrown here also
    // says what earlier attempts may have done, which getToken cannot know. Everything else is
    // rethrown.
    assertSameSession(err);
    if (err instanceof SignInNotRenewedError) throw new SignInNotRenewedError(mayBePartlyDone());
    throw err;
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const attemptTimeoutMs = options.attemptTimeoutMs ?? API_ATTEMPT_TIMEOUT_MS;
  const sendOptions: RetryRequestOptions = {
    ...options,
    attemptTimeoutMs,
    assertMaySend: () => {
      assertSameSession();
      options.assertMaySend?.();
    },
    onAttempt: (attempt) => {
      attempts = attempt;
      options.onAttempt?.(attempt);
    },
    onResend: (failed) => {
      mayHaveApplied ||= mayHaveReachedEndpoint(failed);
      options.onResend?.(failed);
    },
  };

  // Transient failures are retried inside fetchWithRetry, as retryPolicy.ts allows; a 401 is
  // returned as-is and handled just below, separately from those retries.
  const response = await fetchWithRetry(url, { ...init, headers }, sendOptions, deps.retry);

  // Automatically force a silent Entra token refresh once if the API returned 401.
  if (response.status === 401 && !refreshed && token) {
    // One resend with the fresh token, without a second round of retries. The options, and so
    // the idempotency key, are the same: it is still the same user action.
    return sendAuthenticated<T>(url, init, { ...options, maxAttempts: 1 }, deps, readBody, true, {
      resent: attempts > 1,
      mayHaveApplied,
    });
  }

  const etag = parseEtag(response.headers.get('ETag'));

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const err = (await response.json()) as { error?: string } | null;
      if (err?.error) message = err.error;
    } catch (err) {
      // response.json() throws SyntaxError when the error body is not JSON (for example a
      // gateway's HTML page) and TypeError when the body stream fails mid-read; the attempt's
      // time limit firing mid-read is a TimeoutError DOMException. The status-code message set
      // above is still thrown just below, so nothing is lost. Anything else is a bug and is
      // rethrown.
      if (!(err instanceof SyntaxError || err instanceof TypeError || isDomException(err, 'TimeoutError'))) {
        throw err;
      }
    }
    throw new ApiError(message, response.status, {
      etag,
      retried: before.resent || attempts > 1,
      earlierAttemptMayHaveApplied: mayHaveApplied,
      retryAfterMs: parseRetryAfterMs(response.headers.get('Retry-After')),
    });
  }

  try {
    return { body: await readBody(response), etag };
  } catch (err) {
    // The attempt's time limit also bounds reading the body (see fetchWithRetry). A body that
    // stalls past it rejects with a TimeoutError DOMException, reported like any other timeout.
    // A read whose body is malformed (SyntaxError) or broke off (TypeError) is a
    // DamagedAnswerError; the API can cut a recipe list off when the day's traffic is used up.
    // Everything else is rethrown unchanged, a write's damaged answer included: that write may
    // have been saved, and callers tell so by the error's type (importMessage.ts).
    //
    // Known limit, accepted: the status line said the write succeeded but its body did not
    // arrive in time, so a saved PUT is reported as "did not answer". The form stays open with
    // the edits; pressing Save again sends the version the form opened with, gets a 412 (our own
    // write changed it) and shows the conflict dialog, where "Load their version" shows the saved
    // edit and "Keep my changes" saves it again harmlessly. Nothing is lost or duplicated, and a
    // body stalling for 30 s after its headers is rare enough not to justify a special path.
    if (isDomException(err, 'TimeoutError')) throw new RequestTimeoutError(attemptTimeoutMs, err);
    if (isRead && (err instanceof SyntaxError || err instanceof TypeError)) throw new DamagedAnswerError(err);
    throw err;
  }
}

// RFC 9110 section 8.8.3: entity-tag = [ "W/" ] DQUOTE *etagc DQUOTE, where etagc excludes the
// double quote, controls and space. The length cap keeps a hostile header out of memory and logs.
const ENTITY_TAG = /^(W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/;
const MAX_ETAG_LENGTH = 256;

/**
 * The entity tag exactly as received, to send back in If-Match, or null when the value is
 * missing or is not a well-formed entity tag. Untrusted input: never echoed if malformed.
 */
export function parseEtag(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_ETAG_LENGTH) return null;
  return ENTITY_TAG.test(value) ? value : null;
}
