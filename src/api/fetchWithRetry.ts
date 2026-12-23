// Sends one request with the retry policy in retryPolicy.ts applied. Kept apart from
// recipesApi.ts (which reads Vite's import.meta.env and the sign-in state) so the retry loop can
// be tested with a fake fetch. Authentication, including the 401 token refresh, stays with the
// caller: a 401 is returned here like any other final response.
import { anySignal } from '../utils/anySignal.ts';
import { RequestTimeoutError } from '../utils/errors.ts';
import { retryDelayMs, shouldRetry, type AttemptOutcome } from './retryPolicy.ts';

export interface RetryRequestOptions {
  /** Aborts the request and any wait between attempts; the abort reason is thrown. */
  signal?: AbortSignal;
  /** Sent as the Idempotency-Key header, the same value on every attempt. */
  idempotencyKey?: string;
  /**
   * Lowers the policy's attempt cap for this call. The resend after a 401 token refresh uses 1,
   * so a refresh does not start a second round of retries.
   */
  maxAttempts?: number;
  /**
   * Aborts an attempt that has not finished within this many ms (headers and body together)
   * and treats it like a network failure: retried when the policy allows, otherwise a
   * RequestTimeoutError is thrown. Unset means no limit. authenticatedFetchJson sets
   * API_ATTEMPT_TIMEOUT_MS by default.
   */
  attemptTimeoutMs?: number;
  /**
   * The longest Retry-After this call waits out; MAX_RETRY_AFTER_MS when unset. An import raises
   * it, because its own rate limit asks for up to a minute (see importRecipesRequest).
   */
  maxRetryAfterMs?: number;
  /**
   * Called just before every attempt, the first included and so after every wait. Throwing stops
   * the request there: nothing more is sent, and the error reaches the caller.
   */
  assertMaySend?: () => void;
  /** Called with the 1-based attempt number just before each attempt is sent. */
  onAttempt?: (attempt: number) => void;
  /** Called when a failed attempt is about to be resent, with what happened to it. */
  onResend?: (failed: AttemptOutcome) => void;
}

/** Replaceable for tests; production uses the globals. */
export interface RetryDependencies {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

/** Resolves after ms, or rejects with the signal's reason as soon as it aborts. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Sends the request, retrying transient failures as retryPolicy.ts allows. Returns the last
 * response, successful or not, so the caller keeps its own error handling. Throws the abort
 * reason when the signal aborts, and the last network error when retries run out.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: RetryRequestOptions = {},
  deps: RetryDependencies = {}
): Promise<Response> {
  const send = deps.fetch ?? ((u: string, i: RequestInit) => fetch(u, i));
  const sleep = deps.sleep ?? abortableSleep;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;

  // Either signal aborts the call; neither is dropped when both are given.
  const signal =
    options.signal && init.signal
      ? anySignal([options.signal, init.signal])
      : (options.signal ?? init.signal ?? undefined);
  const method = init.method ?? 'GET';
  const headers = new Headers(init.headers);
  const hasIdempotencyKey = Boolean(options.idempotencyKey);
  const maxAttempts = options.maxAttempts ?? Number.POSITIVE_INFINITY;
  const mayRetry = (attempt: number, outcome: { status?: number; networkError: boolean }) =>
    attempt < maxAttempts && shouldRetry({ method, ...outcome, hasIdempotencyKey, attempt });
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }

  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    // Nothing is awaited between this check and the send below, so it cannot go stale.
    options.assertMaySend?.();

    // A fresh timer per attempt, so a retry gets the full limit. It is left running after the
    // response arrives so that it also bounds reading the body; it is never cleared because
    // AbortSignal.timeout has no clear, and firing after the body is read does nothing.
    const limit = options.attemptTimeoutMs;
    const timeout = limit === undefined ? undefined : AbortSignal.timeout(limit);
    const attemptSignal = timeout && signal ? anySignal([signal, timeout]) : (timeout ?? signal);

    let response: Response;
    try {
      options.onAttempt?.(attempt);
      response = await send(url, { ...init, headers, signal: attemptSignal });
    } catch (err) {
      // fetch rejects with a TypeError when no response arrived (offline, DNS, connection
      // reset, CORS failure) and with the signal's reason when the caller aborted. Only the
      // first is a candidate for a retry; an abort, or anything else, is rethrown untouched.
      // The caller's abort is checked first: it wins even when the attempt timer fired too.
      if (signal?.aborted) throw err;
      // The attempt timer fired: no answer in time. The request may have reached the server,
      // exactly as with a dropped connection, so it is retried by the same rule.
      if (timeout?.aborted && limit !== undefined) {
        if (!mayRetry(attempt, { networkError: true })) throw new RequestTimeoutError(limit, err);
        options.onResend?.({ networkError: true });
        await sleep(retryDelayMs({ attempt, retryAfterHeader: null, random, now }) ?? 0, signal);
        continue;
      }
      if (!(err instanceof TypeError)) throw err;
      if (!mayRetry(attempt, { networkError: true })) throw err;
      options.onResend?.({ networkError: true });
      await sleep(retryDelayMs({ attempt, retryAfterHeader: null, random, now }) ?? 0, signal);
      continue;
    }

    if (response.ok) return response;
    if (!mayRetry(attempt, { status: response.status, networkError: false })) {
      return response;
    }
    const delay = retryDelayMs({
      attempt,
      retryAfterHeader: response.headers.get('Retry-After'),
      random,
      now,
      maxRetryAfterMs: options.maxRetryAfterMs,
    });
    // The server asked for a longer wait than the app will sit through: surface the error now.
    if (delay === null) return response;
    // Release the discarded response's connection before waiting. cancel() rejects only when the
    // body is already locked or errored; the response is being thrown away either way, so that
    // rejection changes nothing and is deliberately ignored.
    response.body?.cancel().catch(() => undefined);
    options.onResend?.({ status: response.status, networkError: false });
    await sleep(delay, signal);
  }
}
