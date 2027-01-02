// Shared error helpers for the frontend. Nothing here sends data anywhere: reportError only
// writes to the browser console, where a developer reproducing a problem will look.
import { isLongWait } from '../api/retryPolicy.ts';

/** The API's answer (ApiResults.cs) to a request without a valid sign-in. */
const NOT_SIGNED_IN = 'Authentication required.';

export const UNREACHABLE_MESSAGE = 'The recipe service could not be reached. Check your connection.';
export const SIGN_IN_EXPIRED_MESSAGE =
  'Your sign-in could not be renewed. Try again. If that does not help, sign out and sign in again.';

/** The API's technical messages in the words of the page; any other message as it is. */
function inPlainWords(message: string): string {
  if (message === NOT_SIGNED_IN) return SIGN_IN_EXPIRED_MESSAGE;
  // The second is authenticatedFetch's, for an answer without a message.
  if (message === 'Internal server error.' || /^Request failed \(\d+\)$/.test(message)) {
    return 'Something went wrong in the recipe service. Please try again.';
  }
  // BoundedBodyReader.cs, which counts bytes. The meal plan, the shopping list and the import have words of
  // their own for a 413.
  if (/^Request body is larger than \d+ bytes\.$/.test(message)) {
    return 'This recipe is too large to save. Shorten its text and try again.';
  }
  // RecipeLink.cs, in an import after "Recipe 3: ". The form calls these fields by other names.
  return message
    .replace(/\bimageUrl must be /, 'Photo URL must be ')
    .replace(/\bsourceUrl must be /, 'Source URL must be ')
    .replace(/ must be an http(?:s|\(s\)) URL\.$/, ' must be a full web address that starts with https://.');
}

/** The error's own message, in plain words, when it is an Error, otherwise the caller's fallback text. */
export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return inPlainWords(err.message);
  return err instanceof Error ? err.message : fallback;
}

/** The same for a request to the recipe service, which may not have been reached at all. */
export function requestErrorMessage(err: unknown, fallback: string): string {
  // fetch rejects with a TypeError, worded differently by each browser, when nothing answered.
  if (err instanceof TypeError) return UNREACHABLE_MESSAGE;
  // A success answer to a write whose body is not JSON (authenticatedFetch), so it may have been done.
  if (err instanceof SyntaxError) {
    return 'The answer from the recipe service could not be read, so this may or may not have been done. Check before trying again.';
  }
  return errorMessage(err, fallback);
}

/** The same while the recipe form is open: signing out, or closing it to check, would lose what was typed. */
export function openFormErrorMessage(err: unknown, fallback: string, isNew = false): string {
  if (err instanceof ApiError && err.message === NOT_SIGNED_IN) {
    return 'Your sign-in could not be renewed. What you typed is still here. Wait a minute, then try again. Signing out would lose it.';
  }
  if (err instanceof SyntaxError) {
    // Unchanged, a new recipe keeps its key, as after a sign-in that was not renewed.
    return isNew
      ? 'The answer from the recipe service could not be read, so this recipe may or may not be saved. What you typed is still here. Save it again without changes: that cannot make a second copy.'
      : 'The answer from the recipe service could not be read, so this recipe may or may not be saved. What you typed is still here. Press Save Changes again when you are ready.';
  }
  return requestErrorMessage(err, fallback);
}

/**
 * Logs an error that is about to be shown to the user, with the action that failed, so the
 * stack trace survives even though the UI shows only the message.
 */
export function reportError(context: string, err: unknown): void {
  console.error(`[recipe-vault] ${context}:`, err);
}

/** Extra facts about a failed API call, beyond its status. */
export interface ApiErrorDetails {
  /** The response's ETag header: on a 412, the recipe's current version. Null when absent. */
  etag?: string | null;
  /**
   * True when the request was sent more than once (the retry policy resent it). A 412 on a
   * resent PUT may be caused by our own earlier attempt having been saved.
   */
  retried?: boolean;
  /**
   * True when an earlier attempt of this request may have reached the endpoint and done its
   * work: it got no answer, or a 502/503/504. False when every earlier attempt was refused
   * before the endpoint ran (a 429 from the rate limiter), or there was none.
   */
  earlierAttemptMayHaveApplied?: boolean;
  /** The wait the response asked for (parseRetryAfterMs); null when it named none that is usable. */
  retryAfterMs?: number | null;
}

/** A failed API call, with the HTTP status the API answered. */
export class ApiError extends Error {
  readonly status: number;
  readonly etag: string | null;
  readonly retried: boolean;
  readonly earlierAttemptMayHaveApplied: boolean;
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number, details: ApiErrorDetails = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.etag = details.etag ?? null;
    this.retried = details.retried ?? false;
    this.earlierAttemptMayHaveApplied = details.earlierAttemptMayHaveApplied ?? false;
    this.retryAfterMs = details.retryAfterMs ?? null;
  }
}

/** True when the API asked for a wait of more than a minute: a limit for the whole day is used up. */
export function asksForLongWait(err: unknown): err is ApiError {
  return err instanceof ApiError && isLongWait(err.retryAfterMs);
}

/**
 * Thrown when the answer to a read broke off part-way or is not JSON. The browser's own error is
 * kept as `cause`; this class exists so the user sees a sentence instead of "Unexpected end of
 * JSON input".
 */
export class DamagedAnswerError extends Error {
  // Declared here because the project's lib is ES2020, whose Error type has no `cause`.
  readonly cause: unknown;

  constructor(cause: unknown) {
    super('The answer from the recipe service was cut off or damaged. Please try again.');
    this.name = 'DamagedAnswerError';
    this.cause = cause;
  }
}

/**
 * True when a PUT or DELETE sent with If-Match was refused because the recipe changed since
 * that version was read (412 Precondition Failed). err.etag then holds the current version.
 */
export function isPreconditionFailed(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 412;
}

/**
 * Thrown when an API request got no answer within its time limit, on every attempt the retry
 * policy allowed. The underlying TimeoutError DOMException is kept as `cause`; this class
 * exists so the user sees a sentence instead of "signal timed out".
 */
export class RequestTimeoutError extends Error {
  // Declared here because the project's lib is ES2020, whose Error type has no `cause`.
  readonly cause: unknown;

  constructor(timeoutMs: number, cause: unknown) {
    super(
      `The recipe service did not answer within ${Math.round(timeoutMs / 1000)} seconds. Please try again.`
    );
    this.name = 'RequestTimeoutError';
    this.cause = cause;
  }
}

/**
 * Thrown instead of sending a request, or sending it again, once the session it started in has
 * ended. mayHaveApplied: an earlier attempt may have done its work, so the message must not say
 * that the action was stopped.
 */
export class SessionChangedError extends Error {
  // Declared here because the project's lib is ES2020, whose Error type has no `cause`.
  readonly cause: unknown;

  constructor(mayHaveApplied: boolean, cause?: unknown) {
    super(
      mayHaveApplied
        ? 'You signed out before this finished, but some or all of it may already have been done. Sign in and check your recipes before trying again.'
        : 'You signed out before this finished, so it was stopped. Sign in and try again.'
    );
    this.name = 'SessionChangedError';
    this.cause = cause;
  }
}

/**
 * Thrown instead of sending a request, or sending it again, when the user went back instead of
 * renewing the sign-in it needs. The session goes on. mayHaveApplied: as for SessionChangedError.
 */
export class SignInNotRenewedError extends Error {
  readonly mayHaveApplied: boolean;

  constructor(mayHaveApplied: boolean) {
    super(
      mayHaveApplied
        ? 'Your sign-in was not renewed before this finished, but some or all of it may already have been done. Check before trying again.'
        : 'Your sign-in was not renewed, so this did not finish. Try again when you are ready.'
    );
    this.name = 'SignInNotRenewedError';
    this.mayHaveApplied = mayHaveApplied;
  }
}

/**
 * True only when the API refused the request because the sign-in is no longer valid (401). Any
 * other failure (a 500, a timeout, the network) says nothing about the session, so it must not
 * sign the user out.
 */
export function isSessionExpired(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/** Whether the API reported the resource as not found (404), e.g. already deleted. */
export function isAlreadyGone(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 404;
}

/**
 * True when a keyed POST (create, duplicate, import) ended in 409: the server is still working
 * on the first request with that Idempotency-Key, which outlasted every retry. The outcome is
 * not known yet: the server can still fail the write and release the key. Only meaningful for
 * keyed POSTs: on a PUT, 409 is a real edit conflict, so never call this for an update.
 */
export function isKeyedSaveStillRunning(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}

/**
 * Shown for a duplicate when isKeyedSaveStillRunning is true. Promises nothing. An import says
 * IMPORT_STILL_SAVING instead (importMessage.ts), and the recipe form the message below.
 */
export const STILL_SAVING_MESSAGE = 'Still saving - refresh in a few seconds to check.';

/**
 * Shown in the recipe form when saving a new recipe is still running. The form stays open with
 * the input, and its button resends it with the same key, so pressing it again cannot save twice.
 */
export const STILL_SAVING_RETRY_MESSAGE =
  "Still saving - wait a moment, then press Create Recipe again. It won't create a duplicate.";

/**
 * Shown in the recipe form when the user went back instead of renewing the sign-in. Says nothing about
 * an earlier press of Save, which may have been saved although its answer was lost.
 */
export const NOT_RENEWED_IN_FORM_MESSAGE =
  'Your sign-in was not renewed, so nothing was saved this time. What you typed is still here. Save it when you are ready.';

/** The same for an edit that may have been saved. Saving again repeats it on the same recipe. */
export const EDIT_NOT_RENEWED_MAY_BE_SAVED_MESSAGE =
  'Your sign-in was not renewed, so this recipe may or may not be saved. What you typed is still here. Press Save Changes again when you are ready.';

/**
 * The same for a new recipe. Only an unchanged one keeps its key (keyForSubmission): with its text
 * changed, Save sends a new key and could save a second recipe.
 */
export const NEW_NOT_RENEWED_MAY_BE_SAVED_MESSAGE =
  'Your sign-in was not renewed, so this recipe may or may not be saved. What you typed is still here. Save it again without changes: that cannot make a second copy.';

/** A new recipe whose answer never came may be saved all the same. Unchanged, it keeps its key, as above. */
const newMayBeSaved = (cause: string, first = 'Check your connection') =>
  `${cause}, so this recipe may or may not be saved. What you typed is still here. ${first}, then save it again without changes: that cannot make a second copy.`;

/** In place of that promise once the recipe was changed during the save: Save then sends it with a new key. */
const CHANGED_MAY_BE_TWICE = 'If your list then shows it twice, delete the one without your newest changes.';

/**
 * The message the recipe form shows when saving fails. A 409 means "still saving" only for a
 * new recipe (a keyed POST); for an update it is an edit conflict and keeps its own message.
 * `changedSince`: the form is no longer what that save sent.
 */
export function formSaveErrorMessage(err: unknown, creating: boolean, changedSince = false): string {
  if (!creating || !changedSince) return saveErrorMessage(err, creating);
  if (isKeyedSaveStillRunning(err)) {
    return `Still saving - wait a moment, then press Create Recipe again. ${CHANGED_MAY_BE_TWICE}`;
  }
  return saveErrorMessage(err, creating).replace(
    / without changes: that cannot make a second copy\.$/,
    `. ${CHANGED_MAY_BE_TWICE}`
  );
}

function saveErrorMessage(err: unknown, creating: boolean): string {
  if (creating && isKeyedSaveStillRunning(err)) return STILL_SAVING_RETRY_MESSAGE;
  if (err instanceof SignInNotRenewedError) {
    if (!err.mayHaveApplied) return NOT_RENEWED_IN_FORM_MESSAGE;
    return creating ? NEW_NOT_RENEWED_MAY_BE_SAVED_MESSAGE : EDIT_NOT_RENEWED_MAY_BE_SAVED_MESSAGE;
  }
  if (creating && err instanceof TypeError) return newMayBeSaved('The recipe service could not be reached');
  if (creating && err instanceof RequestTimeoutError) return newMayBeSaved('The recipe service did not answer in time');
  if (creating && err instanceof ApiError && err.status >= 500 && err.earlierAttemptMayHaveApplied) {
    return newMayBeSaved('Something went wrong in the recipe service', 'Wait a minute');
  }
  return openFormErrorMessage(err, 'Could not save recipe.', creating);
}

/** True when err is a DOMException whose name is one of the given names. */
export function isDomException(err: unknown, ...names: string[]): err is DOMException {
  return err instanceof DOMException && names.includes(err.name);
}
