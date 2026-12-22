// What a failed save of a user's document means: whether it may be stored anyway, whether to try
// again, and what to tell the user.
import { mayHaveReachedEndpoint } from '../api/retryPolicy';
import { ApiError, errorMessage, isPreconditionFailed, isSessionExpired } from './errors';
import type { DocumentKind } from './kitchenSanitize';

/** False only when the store certainly refused the save without storing it. */
export function mayHaveBeenSaved(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  const { status, earlierAttemptMayHaveApplied } = err;
  return earlierAttemptMayHaveApplied || (status >= 500 && mayHaveReachedEndpoint({ status, networkError: false }));
}

/**
 * Whether to try the same save again without being asked. After a 400 or a 413 only another
 * document can succeed. After a 401 the same one can, once the sign-in is renewed, but that may
 * need a pop-up, which a browser allows only after a click: so it waits for the user.
 */
export function isWorthRetrying(err: unknown): boolean {
  return !(err instanceof ApiError) || err.status >= 500 || err.status === 429 || err.status === 412;
}

type Names = Pick<DocumentKind<unknown>, 'name' | 'rowsName'>;

/** A failed load, or with `unsaved` changes a failed save, for the user. */
export function failureText(err: unknown, kind: Names, unsaved: boolean, willRetry: boolean): string {
  const what = unsaved ? `Your last changes to the ${kind.name} are not saved.` : `Could not load the ${kind.name}.`;
  return `${what} ${failureReason(err, kind)}${willRetry ? ' The app will try again.' : ''}`;
}

function failureReason(err: unknown, { name, rowsName }: Names): string {
  // fetch rejects with a TypeError, worded differently by each browser, when nothing answered.
  if (err instanceof TypeError) return 'The recipe service could not be reached.';
  if (isPreconditionFailed(err)) return 'It keeps being changed in another tab or on another device.';
  if (isSessionExpired(err)) {
    return 'Your sign-in could not be renewed. Try again. If that does not help, sign out and sign in again.';
  }
  // The API's own message counts bytes, which says nothing about what to do.
  if (err instanceof ApiError && err.status === 413) {
    return `The ${name} has become too large to save. Remove some ${rowsName}, and the rest will be saved.`;
  }
  return errorMessage(err, 'Something went wrong.');
}
