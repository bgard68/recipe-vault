// The bearer token the API calls send: taken from MSAL silently, or else through a renewal pop-up (see
// authRenewal.ts), and only ever for the account and session that asked for it.
import {
  AuthError,
  BrowserAuthErrorCodes,
  InteractionRequiredAuthError,
  type AccountInfo,
  type AuthenticationResult,
} from '@azure/msal-browser';
import type { AuthSessionState } from '../types/recipe';
import { SessionChangedError } from '../utils/errors';
import { buildSessionFromResult, forgetUnlessSignedIn, getSessionAccount } from './authEntraAccount';
import { allowRenewalWindows, allowRenewalWindowsIfAsked, renewInWindow } from './authRenewal';
import { captureApiSession, getCurrentSession, updateCurrentSession } from './authSessionStore';
import {
  ENTRA_API_SCOPE,
  getMsal,
  getRequestScopes,
  isEntraFrontendConfigured,
  type MsalClient,
} from './entraClient';

/** Keeps the session's token expiry current after MSAL hands out a new token. */
function recordTokenResult(account: AccountInfo, result: AuthenticationResult): string {
  const session = getCurrentSession();
  if (session) updateCurrentSession(buildSessionFromResult(account, result, session.storage));
  return ENTRA_API_SCOPE ? result.accessToken : result.idToken;
}

/**
 * Returns a fresh Bearer JWT from Microsoft Entra External ID.
 * MSAL automatically rotates tokens silently using its PKCE refresh flow. Throws, rather than
 * returning a token, when the user signed out meanwhile or the renewal pop-up comes back with a
 * different account.
 */
export async function getApiBearerToken(forceRefresh = false): Promise<string | null> {
  // The account and session this request is for: the user can sign out, and somebody else sign
  // in, during any of the waits below.
  const requestAccount = getSessionAccount();
  if (!isEntraFrontendConfigured || !requestAccount) return null;
  const isSessionCurrent = captureApiSession();
  // Before the waits below, which can be long: what counts is the click this request comes from.
  allowRenewalWindowsIfAsked();
  const pca = await getMsal();
  const renewed = await acquireToken(pca, requestAccount, forceRefresh, isSessionCurrent);
  if (!renewed) return null;

  // MSAL has stored the answer by now, even when the user signed out while it was on its way.
  await forgetUnlessSignedIn(pca, [renewed.account]);
  assertStillSignedIn(isSessionCurrent);
  // MSAL returns whichever account the user picked in the pop-up, not necessarily the one asked
  // for. Another account's token must not be used or recorded: the request, and every later one,
  // would act on that account's recipes. Thrown, not null, so the request is never sent and the
  // caller shows the reason.
  if (renewed.account.homeAccountId !== requestAccount.homeAccountId) {
    throw new Error(
      'That is not the Microsoft account you are signed in with. Try again with the same account, or sign out first to switch accounts.'
    );
  }
  return recordTokenResult(renewed.account, renewed);
}

/**
 * Throws when the session a token was asked for has ended: the token must not be used for, or
 * recorded in, whatever session there is now. Says that the work was stopped, which is true of a
 * token; authenticatedFetch replaces the error when an earlier attempt of its request may have
 * been saved.
 */
function assertStillSignedIn(isSessionCurrent: () => boolean): void {
  if (!isSessionCurrent()) throw new SessionChangedError(false);
}

/** A token result for the account, silently or else through a pop-up; null when MSAL gave none. */
async function acquireToken(
  pca: MsalClient,
  account: AccountInfo,
  forceRefresh: boolean,
  isSessionCurrent: () => boolean
): Promise<AuthenticationResult | null> {
  try {
    const result = await pca.acquireTokenSilent({ account, scopes: getRequestScopes(), forceRefresh });
    // Renewed without a window, so the next time one is needed is news to the user. A stored token
    // proves nothing: the API may be refusing it, which is what asks for the window.
    if (!result.fromCache) allowRenewalWindows();
    return result;
  } catch (err) {
    // acquireTokenSilent throws an MSAL AuthError. InteractionRequiredAuthError means the
    // session needs the user again: a pop-up sign-in is tried, and its token is used. So does
    // timed_out: only MSAL's hidden frame ends in it, tried once the refresh token is of no use
    // (see resumeEntraSession in authEntra.ts). Any other AuthError (network, cache) returns null,
    // so the request goes out without a token and the API's 401 is what the user sees. A non-MSAL
    // error is a bug and is rethrown.
    if (!(err instanceof AuthError)) throw err;
    const needsUser = err instanceof InteractionRequiredAuthError || err.errorCode === BrowserAuthErrorCodes.timedOut;
    if (!needsUser) return null;
  }
  // Nobody wants a pop-up for an account that signed out meanwhile.
  assertStillSignedIn(isSessionCurrent);
  try {
    return await renewInWindow({
      // The override replaces a window that was given up, which MSAL goes on waiting for.
      open: () =>
        pca.acquireTokenPopup({ account, scopes: getRequestScopes(), overrideInteractionInProgress: true }),
      discard: (late) => forgetUnlessSignedIn(pca, [late.account]),
    });
  } catch (popupErr) {
    // acquireTokenPopup throws an AuthError when the pop-up fails or was not finished in time; the
    // request then goes out without a token, as above. A blocked pop-up does not end up here:
    // renewInWindow goes on waiting for a click. Anything else is rethrown: the user went back, or
    // the session ended, and the request must not be sent.
    if (!(popupErr instanceof AuthError)) throw popupErr;
    return null;
  }
}

export async function refreshEntraSession(): Promise<AuthSessionState | null> {
  if (!isEntraFrontendConfigured || !getSessionAccount()) return getCurrentSession();
  // getApiBearerToken returns null when MSAL could not get a token. Say so, rather than
  // returning the old session and letting the caller report a refresh that did not happen.
  const token = await getApiBearerToken(true);
  if (!token) throw new Error('Could not renew your sign-in. Try signing in again.');
  return getCurrentSession();
}
