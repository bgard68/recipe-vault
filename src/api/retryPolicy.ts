// When to retry a failed API call, and how long to wait first. Pure functions only: no fetch,
// no timers, no clock or randomness that the caller cannot replace, so every rule is testable.
//
// Follows the Azure retry guidance (few attempts, capped exponential backoff with full jitter)
// and RFC 9110 (Retry-After as delta-seconds or an HTTP-date). The API runs on a free tier, so
// the attempt cap is deliberately small.

/** Attempts in total, the first one included. */
export const MAX_ATTEMPTS = 3;

/**
 * How long one attempt of an API request may go unanswered before it is aborted and counts as a
 * network failure (retried when the method allows, see shouldRetry). Without it a hung request
 * held the recipe form in "Saving..." with every way out disabled.
 *
 * 30 s matches the health probe's API_PROBE_TIMEOUT_MS (apiWakeup.ts). The API can sleep and
 * take up to API_WAKE_BUDGET_MS (90 s) to wake: the sign-in wake-up wait has its own probe loop
 * and does not use this limit, and a request that hits a sleeping API later is covered by the
 * retries, since MAX_ATTEMPTS attempts of 30 s span the 90 s budget. A request that cannot be
 * retried (an unkeyed POST) should pass the whole wake budget as its own limit instead.
 *
 * Known limit, accepted: a keyed import (or create) that the server takes over 30 s to finish
 * times out on the client while the server keeps working. The retry carries the same
 * Idempotency-Key, so the server answers 409 "still running" rather than importing twice, and
 * 409 on a keyed POST is itself retried. If every attempt is used up first, the user sees
 * STILL_SAVING_MESSAGE ("Still saving - refresh in a few seconds to check"), which is true:
 * nothing is lost or duplicated, and a refresh shows the result.
 */
export const API_ATTEMPT_TIMEOUT_MS = 30_000;

/** The longest server-requested wait honoured. A longer Retry-After means give up now. */
export const MAX_RETRY_AFTER_MS = 10_000;

/** Backoff without Retry-After: random() * min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2^attempt). */
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_CAP_MS = 8_000;

// Statuses that say "try again later" without saying the request was wrong. 500 is left out on
// purpose: it usually means a bug the same request will hit again.
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);

// RFC 9110 section 9.2.2: repeating these has the same effect as sending them once.
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

export interface RetryDecisionInput {
  /** HTTP method; missing means GET, as in fetch. Case does not matter. */
  method?: string;
  /** The response status, when a response arrived. */
  status?: number;
  /** True when no response arrived at all (fetch rejected with a network failure). */
  networkError: boolean;
  /**
   * True when the request carries an Idempotency-Key. It makes a POST safe to repeat only once
   * the server deduplicates on it (see SERVER_DEDUPLICATES_IDEMPOTENCY_KEYS).
   */
  hasIdempotencyKey: boolean;
  /** 1-based number of the attempt that just failed. */
  attempt: number;
}

/**
 * Whether the API deduplicates POSTs on their Idempotency-Key. It does, as of the stage 2 API
 * change: the server records the key and, for a repeat, returns the recipes it saved as they are
 * now (not a copy of the first response), so a keyed POST is safe to resend after a 502/503/504
 * or a dropped connection. It answers 409 while the first request with the key is still running,
 * and 422 when the key is reused with a different body. Setting this to false makes a keyed POST
 * retry like an unkeyed one again.
 */
export const SERVER_DEDUPLICATES_IDEMPOTENCY_KEYS = true;

/** True when the failed attempt should be sent again. */
export function shouldRetry({
  method,
  status,
  networkError,
  hasIdempotencyKey,
  attempt,
}: RetryDecisionInput): boolean {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt >= MAX_ATTEMPTS) return false;

  const verb = (method ?? 'GET').toUpperCase();
  const safeToRepeat =
    IDEMPOTENT_METHODS.has(verb) || (hasIdempotencyKey && SERVER_DEDUPLICATES_IDEMPOTENCY_KEYS);

  if (networkError) {
    // The request may have reached the server and done its work before the connection broke.
    return safeToRepeat;
  }
  // On a keyed POST, 409 means "the first request with this key is still being processed":
  // waiting and resending gets its result once it completes. On any other request 409 is a real
  // conflict (PUT answers 409 for a concurrent edit) and repeating it changes nothing.
  if (status === 409) {
    return verb === 'POST' && hasIdempotencyKey && SERVER_DEDUPLICATES_IDEMPOTENCY_KEYS;
  }
  if (status === undefined || !TRANSIENT_STATUSES.has(status)) return false;

  // On this API a 429 means the request was refused before any work was done: the rate limiter
  // runs before the endpoint, and a throttled Cosmos write (import, restore) is one atomic batch
  // that saved nothing. So even an unkeyed POST cannot be applied twice. That is a property of
  // this server, not of 429 in general. A 502/503/504 may arrive after the work was done. (The
  // one exception, DELETE /api/me/data, can answer 429 part-way through; DELETE is idempotent,
  // so resending it is safe either way.)
  return status === 429 || safeToRepeat;
}

/** What happened to one failed attempt: a response's status, or no response at all. */
export interface AttemptOutcome {
  status?: number;
  networkError: boolean;
}

/**
 * True when a failed attempt may have reached the endpoint and done its work: no answer arrived
 * (a dropped connection or a timeout), or the gateway answered 502/503/504 or similar after
 * passing the request on. False only for 429: on this API the rate limiter answers before the
 * endpoint runs (see shouldRetry), so a throttled attempt did nothing.
 */
export function mayHaveReachedEndpoint({ status, networkError }: AttemptOutcome): boolean {
  return networkError || status !== 429;
}

export interface RetryDelayInput {
  /** 1-based number of the attempt that just failed. */
  attempt: number;
  /** The raw Retry-After header, or null when the response had none. */
  retryAfterHeader: string | null | undefined;
  /** Returns a number in [0, 1); Math.random in production, fixed in tests. */
  random: () => number;
  /** Current time in ms since the epoch, for an HTTP-date Retry-After. Defaults to Date.now. */
  now?: () => number;
}

// delta-seconds = 1*DIGIT (RFC 9110 section 10.2.3).
const DELTA_SECONDS = /^\d+$/;
// All three HTTP-date forms (IMF-fixdate, rfc850-date, asctime-date) start with a day name.
// Requiring it keeps Date.parse from reading garbage such as "1.5" as a date.
const HTTP_DATE_START = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? /;

/**
 * Parses Retry-After into a wait in ms (never negative), or null when the header is missing or
 * is neither form, in which case it is ignored.
 */
export function parseRetryAfterMs(header: string | null | undefined, now: () => number = Date.now): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (DELTA_SECONDS.test(value)) return Number(value) * 1000;
  if (HTTP_DATE_START.test(value)) {
    const at = Date.parse(value);
    if (!Number.isNaN(at)) return Math.max(0, at - now());
  }
  return null;
}

/**
 * How long to wait before the next attempt, in ms, or null when the server asked for a wait
 * longer than MAX_RETRY_AFTER_MS: then the caller should stop and surface the error.
 */
export function retryDelayMs({ attempt, retryAfterHeader, random, now }: RetryDelayInput): number | null {
  const requested = parseRetryAfterMs(retryAfterHeader, now);
  if (requested !== null) {
    return requested > MAX_RETRY_AFTER_MS ? null : requested;
  }
  // Full jitter: anywhere between no wait and the capped exponential ceiling.
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.floor(random() * ceiling);
}
