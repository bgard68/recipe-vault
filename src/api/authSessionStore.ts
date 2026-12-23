// The signed-in session as the API layer knows it, one per page. Entra sign-in (authEntraAccount.ts)
// and local preview (authLocalPreview.ts) both set it; recipesLocal.ts reads the user id from it.
//
// It also says whether a session is still the one a request started in, which is the one check
// that keeps a request from being sent under somebody else's sign-in (see authenticatedFetch.ts).
import type { AuthSessionState } from '../types/recipe';

let currentSession: AuthSessionState | null = null;
/** Bumped by every sign-in and sign-out, so no two sessions share a number. */
let sessionNumber = 0;

export function getCurrentSession(): AuthSessionState | null {
  return currentSession;
}

/** A sign-in, or a sign-out (null). Requests started before it are not sent again. */
export function setCurrentSession(session: AuthSessionState | null): void {
  currentSession = session;
  sessionNumber += 1;
}

const updateListeners = new Set<(session: AuthSessionState) => void>();

/** New details, such as a renewed token's expiry, for the session there already is. */
export function updateCurrentSession(session: AuthSessionState): void {
  currentSession = session;
  for (const listener of updateListeners) listener(session);
}

/**
 * Calls `listener` with the new details of the same session, never for a sign-in or a sign-out:
 * whoever starts or ends a session already knows. Returns the way to stop.
 */
export function subscribeToSessionUpdates(listener: (session: AuthSessionState) => void): () => void {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
}

/**
 * Returns a check that is true while the session current now still is. Signing out ends a session
 * for good: signing back in, even as the same person, starts another. That is the safer choice: a
 * delete or a save the user walked away from must not carry on, unseen, in the next session, and
 * the hooks drop its result anyway. It needs no account, so local preview is covered too.
 */
export function captureApiSession(): () => boolean {
  const started = sessionNumber;
  return () => started === sessionNumber;
}
