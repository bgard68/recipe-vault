// Microsoft Entra External ID sign-in through MSAL: the client, pop-up sign-in and sign-out,
// and the bearer token the API calls send. Tokens stay in memory only (see getMsal).
import {
  AuthError,
  InteractionRequiredAuthError,
  PublicClientApplication,
  type AccountInfo,
  type AuthenticationResult,
  type Configuration,
} from '@azure/msal-browser';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { probeUntilAvailable, type BackendProbe } from './authBackendProbe';
import { SessionChangedError } from '../utils/errors';
import { captureApiSession, getCurrentSession, setCurrentSession, updateCurrentSession } from './authSessionStore';
import { sentTokenExpiry } from './tokenExpiry';

const ENTRA_CLIENT_ID = (import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined)?.trim() ?? '';
const ENTRA_AUTHORITY = (import.meta.env.VITE_ENTRA_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_KNOWN_AUTHORITY =
  (import.meta.env.VITE_ENTRA_KNOWN_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_API_SCOPE = (import.meta.env.VITE_ENTRA_API_SCOPE as string | undefined)?.trim() ?? '';

/** Five minutes: time to create an account and fetch the emailed code. */
const SIGN_IN_POPUP_TIMEOUT_MS = 5 * 60 * 1000;

/** MSAL's error code when the pop-up did not finish in time, or was closed. */
const SIGN_IN_TIMED_OUT = 'timed_out';

export const isEntraFrontendConfigured = Boolean(ENTRA_CLIENT_ID && ENTRA_AUTHORITY);

/** True when sign-in failed because the pop-up did not finish in time or was closed. */
export function isSignInTimedOut(err: unknown): boolean {
  return err instanceof AuthError && err.errorCode === SIGN_IN_TIMED_OUT;
}

function deriveKnownAuthorities(): string[] {
  if (ENTRA_KNOWN_AUTHORITY) return [ENTRA_KNOWN_AUTHORITY];
  try {
    return [new URL(ENTRA_AUTHORITY).hostname];
  } catch (err) {
    // new URL throws TypeError when VITE_ENTRA_AUTHORITY is empty or not a URL. With no
    // known authority MSAL refuses the external tenant and sign-in fails visibly, so an
    // empty list is the right answer rather than a crash at import time.
    if (!(err instanceof TypeError)) throw err;
    return [];
  }
}

function getRequestScopes(): string[] {
  if (ENTRA_API_SCOPE) {
    return ['openid', 'profile', 'email', ENTRA_API_SCOPE];
  }
  return ['openid', 'profile', 'email'];
}

/** The part of MSAL's client this module uses. */
export type MsalClient = Pick<
  PublicClientApplication,
  | 'initialize'
  | 'getAllAccounts'
  | 'setActiveAccount'
  | 'acquireTokenSilent'
  | 'acquireTokenPopup'
  | 'loginPopup'
  | 'logoutPopup'
>;

const createRealMsalClient = (config: Configuration): MsalClient => new PublicClientApplication(config);

let createMsalClient = createRealMsalClient;
let msalInstance: MsalClient | null = null;
let initPromise: Promise<MsalClient> | null = null;
let activeAccount: AccountInfo | null = null;

/**
 * Test seam only: builds the MSAL client with `create`, so a test can check the configuration
 * and script Microsoft's answers. Starts with nobody signed in, as a page load does. Returns a
 * function that puts the real client back. Production code never calls this.
 */
export function replaceMsalClientForTests(create: (config: Configuration) => MsalClient): () => void {
  const use = (factory: typeof create) => {
    createMsalClient = factory;
    msalInstance = null;
    initPromise = null;
    activeAccount = null;
    setCurrentSession(null);
  };
  use(create);
  return () => use(createRealMsalClient);
}

async function getMsal(): Promise<MsalClient> {
  if (msalInstance) return msalInstance;
  if (initPromise) return initPromise;

  const config: Configuration = {
    auth: {
      clientId: ENTRA_CLIENT_ID,
      authority: ENTRA_AUTHORITY,
      knownAuthorities: deriveKnownAuthorities(),
      // redirect.html is the redirect bridge (see redirect.html): Microsoft returns the
      // sign-in response there, in the pop-up or hidden iframe, and it hands the response
      // to this window. Both addresses must be registered on the app registration.
      redirectUri: `${window.location.origin}/redirect.html`,
      postLogoutRedirectUri: `${window.location.origin}/redirect.html`,
    },
    cache: {
      // memoryStorage keeps ALL tokens strictly in RAM — never written to sessionStorage or
      // localStorage. MSAL 5 refuses redirect sign-in with memoryStorage
      // (in_mem_redirect_unavailable), so sign-in and sign-out use pop-ups, which keep the
      // page and its in-memory tokens alive.
      cacheLocation: 'memoryStorage',
    },
    system: {
      // How long MSAL waits for the pop-up to finish. Its 60-second default covers the whole
      // pop-up, so a first sign-up that waits for an emailed code ran out (timed_out). MSAL 5
      // cannot see a pop-up being closed, so this is also how long it waits after the user closes
      // it. The sign-in screen offers "Start again" meanwhile (see useEntraSignIn.ts).
      popupBridgeTimeout: SIGN_IN_POPUP_TIMEOUT_MS,
    },
  };

  initPromise = (async () => {
    const pca = createMsalClient(config);
    await pca.initialize();
    msalInstance = pca;
    return pca;
  })();

  return initPromise;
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

/**
 * The account MSAL still holds from earlier in this page's life, or null. Tokens live only in
 * memory, so a fresh page load has none: the user signs in with the pop-up (signInWithEntra).
 */
export async function findSignedInAccount(): Promise<AccountInfo | null> {
  const pca = await getMsal();
  const account = pca.getAllAccounts()[0] ?? null;
  if (!account) {
    activeAccount = null;
    setCurrentSession(null);
  }
  return account;
}

/**
 * Resumes the session of an account MSAL already holds, once the API is known to be up. Null
 * when the session needs the user again (a pop-up sign-in).
 */
export async function resumeEntraSession(account: AccountInfo, probe: BackendProbe): Promise<AuthSessionState | null> {
  const pca = await getMsal();
  pca.setActiveAccount(account);
  activeAccount = account;
  try {
    const tokenResult = await pca.acquireTokenSilent({ account, scopes: getRequestScopes() });
    const session = buildSessionFromResult(account, tokenResult, probe.storage);
    setCurrentSession(session);
    return session;
  } catch (err) {
    // acquireTokenSilent throws InteractionRequiredAuthError when the user must sign in again:
    // that is "signed out", not a failure. Anything else is rethrown and shown.
    if (err instanceof InteractionRequiredAuthError) return null;
    throw err;
  }
}

/** Bumped by every sign-in the user starts: only the latest may sign anybody in. */
let latestSignIn = 0;

/**
 * Signs in with a Microsoft pop-up and returns the session. The page stays loaded, so the
 * tokens MSAL keeps in memory survive. `onWaiting` is called if the API is still waking up
 * after sign-in, so the page can say so. `onWindowDone` is called once Microsoft has answered.
 *
 * Calling it again replaces the sign-in still waiting for its pop-up, which then rejects. That is
 * the only way out of a pop-up the user closed, which MSAL cannot see (see getMsal).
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
    // with "interaction_in_progress" for as long as popupBridgeTimeout. The mark is in this page's
    // memory, so no other tab is affected.
    overrideInteractionInProgress: true,
  });
  assertNotReplaced();
  onWindowDone?.();

  // The recipes live behind the API; as in initializeAuth, wait for it to wake up rather
  // than sign the user in to browser-only storage where their changes would not be saved.
  const probe = await probeUntilAvailable(onWaiting);
  assertNotReplaced();
  if (!probe.apiAvailable) {
    throw new Error('The recipe service is not responding. Wait a minute, then try again.');
  }

  pca.setActiveAccount(result.account);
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
    return await pca.acquireTokenPopup({ account, scopes: getRequestScopes() });
  } catch (popupErr) {
    // acquireTokenPopup throws an AuthError when the pop-up is blocked, closed or fails;
    // the request then goes out without a token, as above. Anything else is rethrown.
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
 * Signs the account out of Microsoft with a pop-up. signOut (authApi.ts) has already ended the
 * local session; it is ended here too, so the account is never dropped with its session left open.
 */
export async function signOutOfEntra(): Promise<void> {
  const pca = await getMsal();
  const account = activeAccount ?? pca.getAllAccounts()[0] ?? undefined;
  activeAccount = null;
  setCurrentSession(null);
  // A pop-up, like sign-in: MSAL 5 refuses logoutRedirect with memoryStorage. The pop-up
  // returns to the redirect bridge, which closes it.
  await pca.logoutPopup({
    account,
  });
}
