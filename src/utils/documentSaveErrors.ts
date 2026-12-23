// What a failed save of a user's document means: whether it may be stored anyway, whether to try
// again, and what to tell the user.
import { mayHaveReachedEndpoint } from '../api/retryPolicy';
import {
  ApiError,
  asksForLongWait,
  errorMessage,
  isPreconditionFailed,
  isSessionExpired,
  SignInNotRenewedError,
} from './errors';
import type { DocumentKind } from './kitchenSanitize';

/** False only when the store certainly refused the save without storing it, or it was never sent. */
export function mayHaveBeenSaved(err: unknown): boolean {
  if (err instanceof SignInNotRenewedError) return err.mayHaveApplied;
  if (!(err instanceof ApiError)) return true;
  const { status, earlierAttemptMayHaveApplied } = err;
  return earlierAttemptMayHaveApplied || (status >= 500 && mayHaveReachedEndpoint({ status, networkError: false }));
}

/** A save that was not sent: it would replace stored data that this version of the app cannot hold. */
export class IncompleteDocumentError extends Error {
  constructor() {
    super('The stored document holds more than this version of the app can read.');
    this.name = 'IncompleteDocumentError';
  }
}

/**
 * Whether to try the same save again without being asked. After a 400 or a 413 only another
 * document can succeed, and after an IncompleteDocumentError only another version of the app. After
 * a 401 the same one can, once the sign-in is renewed, but that may need a pop-up, which a browser
 * allows only after a click: so it waits for the user. So does one the user gave up instead of
 * renewing the sign-in: trying again would ask for that window again.
 */
export function isWorthRetrying(err: unknown): boolean {
  if (err instanceof IncompleteDocumentError || err instanceof SignInNotRenewedError) return false;
  return !(err instanceof ApiError) || err.status >= 500 || err.status === 429 || err.status === 412;
}

type Names = Pick<DocumentKind<unknown>, 'name' | 'rowsName'>;

/** Reloading does not help when a row is damaged, or before the newer version is out. */
const getNewestVersion = (name: string) =>
  `Reload the whole page in your browser, not only the ${name}, to get the newest version of the app. If you still see this, try again later. Only as a last resort, delete your ${name} under Account to start a new one: everything in it is lost, including what this page cannot show.`;

/** Told as soon as such a document is read, before the user changes anything in vain. */
export const incompleteText = ({ name }: Names): string =>
  `This page cannot show all of your ${name}, so changes to it will not be saved. ${getNewestVersion(name)}`;

/** A failed load, or with `unsaved` changes a failed save, for the user. */
export function failureText(err: unknown, kind: Names, unsaved: boolean, willRetry: boolean): string {
  const what = unsaved ? `Your last changes to the ${kind.name} are not saved.` : `Could not load the ${kind.name}.`;
  const reason = failureReason(err, kind);
  if (!willRetry) return `${what} ${reason}`;
  // Nobody has to try again when the app does it.
  return `${what} ${reason.replace(/ Please try again\.$/, '')} ${retryText(err)}`;
}

/** The changes are only in this page, so when the wait is long the user must know to keep it open. */
const retryText = (err: unknown): string =>
  asksForLongWait(err) ? 'Keep this page open, and the app will try again later.' : 'The app will try again.';

/** The wait the API asked for before the next try; 0 when it asked for none. */
export const requestedWaitMs = (err: unknown): number => (err instanceof ApiError ? (err.retryAfterMs ?? 0) : 0);

function failureReason(err: unknown, { name, rowsName }: Names): string {
  if (err instanceof IncompleteDocumentError) return `This page cannot show all of it. ${getNewestVersion(name)}`;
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
