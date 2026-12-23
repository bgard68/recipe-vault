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
 * 409 on a keyed POST is itself retried. If every attempt is used up first, the user is told it is
 * still saving, never that it failed: IMPORT_STILL_SAVING for an import (importMessage.ts),
 * STILL_SAVING_MESSAGE for a duplicate and STILL_SAVING_RETRY_MESSAGE in the recipe form
 * (errors.ts). Trying again unchanged sends the same key, so it saves nothing twice.
 */
export const API_ATTEMPT_TIMEOUT_MS = 30_000;

/**
 * The longest server-requested wait honoured, unless the call sets its own (maxRetryAfterMs, as
 * an import does). A longer Retry-After means give up now.
 */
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

  // On this API resending after a 429 cannot apply a request twice, though that is a property of
  // this server, not of 429 in general. The rate limiter refuses a request before the endpoint
  // runs, and a throttled Cosmos write (one item, or one atomic batch) saved nothing. A keyed POST
  // that saved its recipes answers with them even if marking its idempotency record completed was
  // throttled. Some requests can still answer 429 after doing work, and are safe to resend:
  // DELETE /api/me/data deletes one recipe at a time, and DELETE /api/shares ends one link at a
  // time. Either can be throttled part-way through; a resend does what is left.
  // So can two unkeyed POSTs. Restoring the samples writes them in a single batch, but a reset then
  // ends the sharing of the versions it overwrote, which can be throttled (SampleRestoreService.cs);
  // a resend resets the samples again and finishes that. Making a share link may have ended the
  // earlier link before a 429; a resend makes a new one, and the first try's link was never
  // returned to anyone.
  // A 502/503/504 may arrive after the work was done.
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
 * passing the request on. False only for 429, which here usually comes from the rate limiter,
 * before the endpoint runs. That is not true of every request: delete-all and stopping all sharing
 * can answer 429 after doing work (see shouldRetry). For a 404 on a resent DELETE of one recipe
 * this decides whose delete it was, so that 429 must mean that nothing was deleted. The server sees
 * to it: when the clean-up after a delete is throttled, it answers 503 (RecipeDeletionService.cs).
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
  /** The longest requested wait to honour. Defaults to MAX_RETRY_AFTER_MS. */
  maxRetryAfterMs?: number;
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
 * The longest window of the API's short rate limits (RateLimitingSetup.cs). A longer Retry-After
 * comes from a limit for the whole day, and "wait a minute" would be wrong.
 */
const LONGEST_SHORT_WAIT_MS = 60_000;

/** True when the server asked for more than a minute (see parseRetryAfterMs). */
export function isLongWait(retryAfterMs: number | null): boolean {
  return retryAfterMs !== null && retryAfterMs > LONGEST_SHORT_WAIT_MS;
}

/**
 * How long to wait before the next attempt, in ms, or null when the server asked for a wait
 * longer than maxRetryAfterMs: then the caller should stop and surface the error.
 */
export function retryDelayMs({
  attempt,
  retryAfterHeader,
  random,
  now,
  maxRetryAfterMs = MAX_RETRY_AFTER_MS,
}: RetryDelayInput): number | null {
  const requested = parseRetryAfterMs(retryAfterHeader, now);
  if (requested !== null) {
    return requested > maxRetryAfterMs ? null : requested;
  }
  // Full jitter: anywhere between no wait and the capped exponential ceiling.
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.floor(random() * ceiling);
}
