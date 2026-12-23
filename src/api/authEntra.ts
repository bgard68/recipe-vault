// Who is signed in with Microsoft Entra External ID: pop-up sign-in and sign-out, resuming after a
// reload, and the bearer token the API calls send. MSAL keeps the account and its tokens in this tab's
// sessionStorage, so a reload stays signed in (see getMsal in entraClient.ts). MSAL's active account
// says who that is: it is set only once a sign-in is accepted, and nobody else in the storage is ever
// resumed.
import {
  AuthError,
  InteractionRequiredAuthError,
  type AccountInfo,
  type AuthenticationResult,
} from '@azure/msal-browser';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { probeUntilAvailable, type BackendProbe } from './authBackendProbe';
import { reportError, SessionChangedError } from '../utils/errors';
import { announceSignOut, listenForSignOut } from './authOtherTabs';
import { endRenewal, renewInWindow } from './authRenewal';
import { captureApiSession, getCurrentSession, setCurrentSession, updateCurrentSession } from './authSessionStore';
import { startSignInId, storedSignInId } from './authStoredSignIn';
import {
  createRealMsalClient,
  ENTRA_API_SCOPE,
  forgetStoredEntraSignIn,
  getMsal,
  getRequestScopes,
  isEntraFrontendConfigured,
  openedMsal,
  startOverWithMsalClient,
  type CreateMsalClient,
  type MsalClient,
} from './entraClient';
import { sentTokenExpiry } from './tokenExpiry';

export { isEntraFrontendConfigured };

/** MSAL's error code when the pop-up did not finish in time, or was closed. */
const SIGN_IN_TIMED_OUT = 'timed_out';

/** True when sign-in failed because the pop-up did not finish in time or was closed. */
export function isSignInTimedOut(err: unknown): boolean {
  return err instanceof AuthError && err.errorCode === SIGN_IN_TIMED_OUT;
}

let activeAccount: AccountInfo | null = null;

/**
 * Test seam only: builds the MSAL client with `create`, so a test can check the configuration
 * and script Microsoft's answers. Starts with an empty memory, as a page load does; what the tab has
 * stored stays. Returns a function that puts the real client back. Production code never calls this.
 */
export function replaceMsalClientForTests(create: CreateMsalClient): () => void {
  const use = (factory: CreateMsalClient) => {
    startOverWithMsalClient(factory);
    activeAccount = null;
    setCurrentSession(null);
    endRenewal();
  };
  use(create);
  return () => use(createRealMsalClient);
}

/** Ends the sign-in on this page and removes it from the tab. Microsoft is not told. */
export function forgetEntraSignIn(): void {
  activeAccount = null;
  setCurrentSession(null);
  endRenewal();
  forgetStoredEntraSignIn();
}

/**
 * Removes the accounts that are not the signed-in one. MSAL stores whoever finishes a pop-up before
 * this module sees the answer: in a window that was given up, as another account during a renewal, or
 * after the user signed out.
 */
async function forgetUnlessSignedIn(pca: MsalClient, accounts: AccountInfo[]): Promise<void> {
  for (const account of accounts) {
    if (account.homeAccountId !== pca.getActiveAccount()?.homeAccountId) await pca.clearCache({ account });
  }
}

function buildSessionFromResult(
  account: AccountInfo,
  result: AuthenticationResult,
  storage: StorageMode
): AuthSessionState {
  const claims = (account.idTokenClaims ?? {}) as {
    oid?: string;
    sub?: string;
    email?: string;
    emails?: string[];
  };
  const email =
    claims.email ||
    (Array.isArray(claims.emails) ? claims.emails[0] : '') ||
    account.username ||
    '';
  const token = ENTRA_API_SCOPE ? result.accessToken : result.idToken;
  const expiresAt = sentTokenExpiry(Boolean(ENTRA_API_SCOPE), token, result.expiresOn);

  return {
    userId: claims.oid || claims.sub || account.localAccountId,
    email,
    displayName: account.name || email.split('@')[0] || 'Chef',
    provider: 'entra-external-id',
    storage,
    tokenExpiresAt: expiresAt,
  };
}

/** Keeps the session's token expiry current after MSAL hands out a new token. */
function recordTokenResult(account: AccountInfo, result: AuthenticationResult): string {
  const session = getCurrentSession();
  if (session) updateCurrentSession(buildSessionFromResult(account, result, session.storage));
  return ENTRA_API_SCOPE ? result.accessToken : result.idToken;
}

/** The account that was signed in when this tab was last loaded, or null. */
export async function findSignedInAccount(): Promise<AccountInfo | null> {
  const pca = await getMsal();
  const account = pca.getActiveAccount();
  // Anything stored without an active account is left from a sign-in that was not accepted.
  if (!account) forgetEntraSignIn();
  return account;
}

/** True while this tab holds a sign-in, also one that could not be resumed. */
export function hasStoredSignIn(): boolean {
  return Boolean(openedMsal()?.getActiveAccount());
}

/**
 * Resumes the session of the account findSignedInAccount found, once the API is known to be up.
 * 'expired' when the user has to sign in again, and null when another tab has signed this one out
 * meanwhile; nothing is then left stored. Throws, with the sign-in still stored, when it may work later.
 */
export async function resumeEntraSession(
  account: AccountInfo,
  probe: BackendProbe
): Promise<AuthSessionState | 'expired' | null> {
  const pca = await getMsal();
  // The wait for the API is long enough for another tab to sign this one out.
  const isStillStored = () => pca.getActiveAccount()?.homeAccountId === account.homeAccountId;
  if (!isStillStored()) return null;
  try {
    const tokenResult = await pca.acquireTokenSilent({ account, scopes: getRequestScopes() });
    // Without a usable refresh token MSAL asks Microsoft, which may answer for whoever is signed in
    // there by now. That is not the person this page would show.
    if (isStillStored() && tokenResult.account.homeAccountId === account.homeAccountId) {
      activeAccount = account;
      const session = buildSessionFromResult(account, tokenResult, probe.storage);
      setCurrentSession(session);
      return session;
    }
  } catch (err) {
    // acquireTokenSilent throws InteractionRequiredAuthError when the user must sign in again:
    // that is "signed out", not a failure. So is a time-out here: only MSAL's hidden frame ends in one,
    // and MSAL tries that frame only when the refresh token is refused, expired or missing, which no
    // later try can mend. Any other AuthError may pass (the network, Microsoft not answering), so the
    // sign-in stays stored for the next load, and the user is told in plain words. MSAL's own go to the
    // log by code only, as its messages can name the account. Anything else is a bug and is rethrown.
    if (!(err instanceof AuthError)) throw err;
    if (!(err instanceof InteractionRequiredAuthError) && !isSignInTimedOut(err)) {
      reportError('Resume the sign-in', err.errorCode);
      if (isStillStored()) {
        throw new Error(
          'You are still signed in on this tab, but your sign-in could not be renewed. Wait a minute, then try again.'
        );
      }
    }
  }
  const outcome = isStillStored() ? 'expired' : null;
  forgetEntraSignIn();
  return outcome;
}

/** Ends this page's sign-in when it is signed out in a duplicate of this tab, then calls `onEnded`. */
export function endWithOtherTabs(onEnded: () => void): () => void {
  return listenForSignOut(() => {
    forgetEntraSignIn();
    onEnded();
  });
}

/** Bumped by every sign-in the user starts: only the latest may sign anybody in. */
let latestSignIn = 0;

/**
 * Signs in with a Microsoft pop-up and returns the session. The page stays loaded, and with it
 * whatever is open in it. `onWaiting` is called if the API is still waking up after sign-in, so the
 * page can say so. `onWindowDone` is called once Microsoft has answered.
 *
 * Calling it again replaces the sign-in still waiting for its pop-up, which then rejects. That is
 * the only way out of a pop-up the user closed, which MSAL cannot see (see entraClient.ts).
 */
export async function signInWithEntra(onWaiting?: () => void, onWindowDone?: () => void): Promise<AuthSessionState> {
  latestSignIn += 1;
  const thisSignIn = latestSignIn;
  // Checked after every wait. MSAL's override is not enough: it cancels the wait for the earlier
  // pop-up, but the end of that wait then clears MSAL's "in progress" mark, which by now is the
  // newer sign-in's. A third sign-in finds no mark and cancels nothing, so the second pop-up can
  // still answer, and that account may not be the one the user signs in with last.
  const assertNotReplaced = () => {
    if (thisSignIn !== latestSignIn) throw new Error('This sign-in was replaced by a newer one.');
  };

  const pca = await getMsal();
  assertNotReplaced();
  const result = await pca.loginPopup({
    scopes: getRequestScopes(),
    // Also takes over from a sign-out whose pop-up was closed, which MSAL would otherwise answer
    // with "interaction_in_progress" for as long as popupBridgeTimeout. The mark is in this tab's
    // sessionStorage, so no other tab is affected.
    overrideInteractionInProgress: true,
  });
  if (thisSignIn !== latestSignIn) await forgetUnlessSignedIn(pca, [result.account]);
  assertNotReplaced();
  onWindowDone?.();
  // Before the wait below, so that a reload during it goes on with this sign-in.
  pca.setActiveAccount(result.account);
  startSignInId();
  const signInId = storedSignInId();
  await forgetUnlessSignedIn(pca, pca.getAllAccounts());

  // The recipes live behind the API; as in initializeAuth, wait for it to wake up rather
  // than sign the user in to browser-only storage where their changes would not be saved.
  const probe = await probeUntilAvailable(onWaiting);
  assertNotReplaced();
  // A copy of this tab, made during that wait, was signed out, and that removed the tokens here too.
  if (storedSignInId() !== signInId) throw new SessionChangedError(false);
  if (!probe.apiAvailable) {
    // The page goes back to the sign-in screen, so nobody may be left signed in behind it.
    forgetEntraSignIn();
    throw new Error('The recipe service is not responding. Wait a minute, then try again.');
  }

  activeAccount = result.account;
  const session = buildSessionFromResult(result.account, result, probe.storage);
  setCurrentSession(session);
  return session;
}

/**
 * Returns a fresh Bearer JWT from Microsoft Entra External ID.
 * MSAL automatically rotates tokens silently using its PKCE refresh flow. Throws, rather than
 * returning a token, when the user signed out meanwhile or the renewal pop-up comes back with a
 * different account.
 */
export async function getApiBearerToken(forceRefresh = false): Promise<string | null> {
  if (!isEntraFrontendConfigured || !activeAccount) return null;

  // The account and session this request is for: the user can sign out, and somebody else sign
  // in, during any of the waits below.
  const requestAccount = activeAccount;
  const isSessionCurrent = captureApiSession();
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
    return await pca.acquireTokenSilent({ account, scopes: getRequestScopes(), forceRefresh });
  } catch (err) {
    // acquireTokenSilent throws an MSAL AuthError. InteractionRequiredAuthError means the
    // session needs the user again: a pop-up sign-in is tried, and its token is used. Any
    // other AuthError (network, cache, or a blocked or closed pop-up) returns null, so the
    // request goes out without a token and the API's 401 is what the user sees. A non-MSAL
    // error is a bug and is rethrown.
    if (!(err instanceof AuthError)) throw err;
    if (!(err instanceof InteractionRequiredAuthError)) return null;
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
    // acquireTokenPopup throws an AuthError when the pop-up is blocked or fails, or was not finished
    // in time; the request then goes out without a token, as above. Anything else is rethrown: the
    // user went back, or the session ended, and the request must not be sent.
    if (!(popupErr instanceof AuthError)) throw popupErr;
    return null;
  }
}

export async function refreshEntraSession(): Promise<AuthSessionState | null> {
  if (!isEntraFrontendConfigured || !activeAccount) return getCurrentSession();
  // getApiBearerToken returns null when MSAL could not get a token. Say so, rather than
  // returning the old session and letting the caller report a refresh that did not happen.
  const token = await getApiBearerToken(true);
  if (!token) throw new Error('Could not renew your sign-in. Try signing in again.');
  return getCurrentSession();
}

/**
 * Signs the account out of Microsoft with a pop-up. The sign-in is first removed here and in this
 * tab's duplicates, whatever becomes of the pop-up: MSAL opens it before it clears its own storage,
 * and clears nothing when another pop-up is still open.
 */
export async function signOutOfEntra(): Promise<void> {
  // Read before it is removed. Without a session it is the stored one that could not be resumed.
  const account = activeAccount ?? openedMsal()?.getActiveAccount() ?? undefined;
  const signInId = storedSignInId();
  forgetEntraSignIn();
  const pca = await getMsal();
  // A pop-up, like sign-in, so the page stays. It returns to the redirect bridge, which closes it.
  const microsoftSignOut = pca.logoutPopup({
    account,
  });
  // Only now that MSAL has opened the pop-up, and before waiting for it: in Chromium, a message sent
  // just before a window opens never reaches a tab that this one opened (measured, December 2026).
  announceSignOut(signInId);
  await microsoftSignOut;
}
