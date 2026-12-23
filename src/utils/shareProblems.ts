// Why a sharing request failed, in plain words. The full error goes to the console (reportError).
import { ApiError, asksForLongWait, RequestTimeoutError, SignInNotRenewedError } from './errors';

/** The API's 403 while its owner has sharing switched off. */
const SHARING_PAUSED = 'Sharing is turned off for now.';
/** The same for somebody who has just pressed "Create a link" and would look for a setting. */
const SHARING_PAUSED_EXPLAINED =
  'Sharing is not available on this site right now. There is nothing you need to change. Links made earlier do not work either until it is back.';

/** `notFound`: what a 404 means for this request; by default nothing more is known. */
export function shareProblem(err: unknown, notFound = 'Please try again.'): string {
  if (err instanceof RequestTimeoutError || err instanceof SignInNotRenewedError) return err.message;
  if (err instanceof TypeError) return 'The recipe service could not be reached. Check your connection.';
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Your sign-in has expired. Sign in again.';
    if (err.status === 403) return err.message === SHARING_PAUSED ? SHARING_PAUSED_EXPLAINED : err.message;
    if (err.status === 404) return notFound;
    // The API's own words: another request changed this recipe's sharing at the same time.
    if (err.status === 409) return err.message;
    if (err.status === 429) {
      // The API's own words for a long wait: they say which daily limit it is and when it ends.
      return asksForLongWait(err) ? err.message : 'There were too many requests. Wait a minute, then try again.';
    }
  }
  return 'Please try again.';
}
