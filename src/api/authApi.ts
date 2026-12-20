import {
  AuthError,
  InteractionRequiredAuthError,
  PublicClientApplication,
  type AccountInfo,
  type AuthenticationResult,
  type Configuration,
} from '@azure/msal-browser';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { API_PROBE_TIMEOUT_MS, waitForApi } from './apiWakeup';
import { sentTokenExpiry } from './tokenExpiry';

const ENTRA_CLIENT_ID = (import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined)?.trim() ?? '';
const ENTRA_AUTHORITY = (import.meta.env.VITE_ENTRA_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_KNOWN_AUTHORITY =
  (import.meta.env.VITE_ENTRA_KNOWN_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_API_SCOPE = (import.meta.env.VITE_ENTRA_API_SCOPE as string | undefined)?.trim() ?? '';
const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '').replace(/\/+$/, '');

const LOCAL_PREVIEW_KEY = 'recipe-vault.local-preview.v1';

/** Five minutes: time to create an account and fetch the emailed code. */
const SIGN_IN_POPUP_TIMEOUT_MS = 5 * 60 * 1000;

/** MSAL's error code when the pop-up did not finish in time, or was closed. */
export const SIGN_IN_TIMED_OUT = 'timed_out';

export const isEntraFrontendConfigured = Boolean(ENTRA_CLIENT_ID && ENTRA_AUTHORITY);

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

let msalInstance: PublicClientApplication | null = null;
let initPromise: Promise<PublicClientApplication> | null = null;
let activeAccount: AccountInfo | null = null;
let currentSession: AuthSessionState | null = null;

async function getMsal(): Promise<PublicClientApplication> {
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
      // cannot see a pop-up being closed, so this is also how long the button stays busy
      // after the user closes it.
      popupBridgeTimeout: SIGN_IN_POPUP_TIMEOUT_MS,
    },
  };

  initPromise = (async () => {
    const pca = new PublicClientApplication(config);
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

export async function probeBackendStorage(timeoutMs?: number): Promise<{
  apiAvailable: boolean;
  storage: StorageMode;
}> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/health`,
      timeoutMs === undefined ? undefined : { signal: AbortSignal.timeout(timeoutMs) }
    );
    if (!res.ok) return { apiAvailable: false, storage: 'browser-local' };
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { apiAvailable: false, storage: 'browser-local' };
    }
    const data = (await res.json()) as { storage: 'cosmos' | 'local-file' };
    return { apiAvailable: true, storage: data.storage };
  } catch (err) {
    // fetch throws TypeError when the API is unreachable (offline, CORS, not deployed) and
    // res.json() SyntaxError on a non-JSON body. Both mean "no API": the app falls back to
    // browser-only preview storage by design, and the UI shows which storage is in use. With
    // a timeout, a check that runs too long rejects with a TimeoutError DOMException, which
    // means "not yet" and is retried by waitForApi.
    // Anything else is a bug and is rethrown.
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
    if (!(err instanceof TypeError || err instanceof SyntaxError || timedOut)) throw err;
    return { apiAvailable: false, storage: 'browser-local' };
  }
}

export function getCurrentSession(): AuthSessionState | null {
  return currentSession;
}

/** Waits up to about 90 seconds for the API to wake up (see apiWakeup.ts). */
function probeUntilAvailable(
  onWaiting?: () => void
): Promise<{ apiAvailable: boolean; storage: StorageMode }> {
  return waitForApi({
    probe: () => probeBackendStorage(API_PROBE_TIMEOUT_MS),
    isAvailable: (probe) => probe.apiAvailable,
    onWaiting,
  });
}

export async function initializeAuth(): Promise<{
  session: AuthSessionState | null;
  storage: StorageMode;
}> {
  if (isEntraFrontendConfigured) {
    const pca = await getMsal();
    // Tokens live only in memory, so a fresh page load has no account: the user signs in
    // with the pop-up (signInWithEntra).
    const account = pca.getAllAccounts()[0] ?? null;

    if (!account) {
      activeAccount = null;
      currentSession = null;
      return { session: null, storage: (await probeBackendStorage()).storage };
    }

    // A signed-in user's recipes live behind the API, so falling back to browser-only storage
    // here would save their changes where they never reach their account. The API on App
    // Service F1 unloads when idle and can be slow to answer its first request, so wait for it
    // before giving up, and then fail loudly instead.
    const probe = await probeUntilAvailable();
    if (!probe.apiAvailable) {
      throw new Error('The recipe service is not responding. Wait a minute, then reload the page to try again.');
    }

    pca.setActiveAccount(account);
    activeAccount = account;

    try {
      const tokenResult = await pca.acquireTokenSilent({
        account,
        scopes: getRequestScopes(),
      });
      const session = buildSessionFromResult(account, tokenResult, probe.storage);
      currentSession = session;
      return { session, storage: probe.storage };
    } catch (err) {
      if (err instanceof InteractionRequiredAuthError) {
        return { session: null, storage: probe.storage };
      }
      throw err;
    }
  }

  const probe = await probeBackendStorage();

  // Local preview mode (only when Entra External ID env vars are not configured yet)
  const raw = sessionStorage.getItem(LOCAL_PREVIEW_KEY);
  if (raw) {
    let saved: { displayName?: string } | null = null;
    try {
      saved = JSON.parse(raw) as { displayName?: string } | null;
    } catch (err) {
      // JSON.parse throws SyntaxError on a corrupt saved preview session; it is treated like
      // a saved null below and dropped, which signs the preview user out, the safe outcome.
      // Anything else is a bug and is rethrown.
      if (!(err instanceof SyntaxError)) throw err;
    }
    if (saved !== null && typeof saved === 'object') {
      const session: AuthSessionState = {
        userId: probe.apiAvailable ? 'local-dev-user' : 'local-preview-user',
        email: 'local@recipevault.localhost',
        displayName: saved.displayName || 'Local Kitchen',
        provider: 'local-preview',
        storage: probe.storage,
        tokenExpiresAt: null,
      };
      currentSession = session;
      return { session, storage: probe.storage };
    }
    sessionStorage.removeItem(LOCAL_PREVIEW_KEY);
  }

  return { session: null, storage: probe.storage };
}

/**
 * Signs in with a Microsoft pop-up and returns the session. The page stays loaded, so the
 * tokens MSAL keeps in memory survive. `onWaiting` is called if the API is still waking up
 * after sign-in, so the page can say so.
 */
export async function signInWithEntra(onWaiting?: () => void): Promise<AuthSessionState> {
  const pca = await getMsal();
  const result = await pca.loginPopup({
    scopes: getRequestScopes(),
  });

  // The recipes live behind the API; as in initializeAuth, wait for it to wake up rather
  // than sign the user in to browser-only storage where their changes would not be saved.
  const probe = await probeUntilAvailable(onWaiting);
  if (!probe.apiAvailable) {
    throw new Error('The recipe service is not responding. Wait a minute, then try again.');
  }

  pca.setActiveAccount(result.account);
  activeAccount = result.account;
  const session = buildSessionFromResult(result.account, result, probe.storage);
  currentSession = session;
  return session;
}

export function enterLocalPreview(
  displayName: string,
  storage: StorageMode
): AuthSessionState {
  const cleanName = displayName.trim() || 'Local Kitchen';
  sessionStorage.setItem(LOCAL_PREVIEW_KEY, JSON.stringify({ displayName: cleanName }));
  const session: AuthSessionState = {
    userId: storage === 'browser-local' ? 'local-preview-user' : 'local-dev-user',
    email: 'local@recipevault.localhost',
    displayName: cleanName,
    provider: 'local-preview',
    storage,
    tokenExpiresAt: null,
  };
  currentSession = session;
  return session;
}

/**
 * Returns a fresh Bearer JWT from Microsoft Entra External ID.
 * MSAL automatically rotates tokens silently using its PKCE refresh flow.
 */
export async function getApiBearerToken(forceRefresh = false): Promise<string | null> {
  if (!isEntraFrontendConfigured || !activeAccount) return null;

  const pca = await getMsal();
  try {
    const result = await pca.acquireTokenSilent({
      account: activeAccount,
      scopes: getRequestScopes(),
      forceRefresh,
    });
    if (currentSession) {
      currentSession = buildSessionFromResult(
        activeAccount,
        result,
        currentSession.storage
      );
    }
    return ENTRA_API_SCOPE ? result.accessToken : result.idToken;
  } catch (err) {
    // acquireTokenSilent throws an MSAL AuthError. InteractionRequiredAuthError means the
    // session needs the user again: a pop-up sign-in is tried, and its token is used. Any
    // other AuthError (network, cache, or a blocked or closed pop-up) returns null, so the
    // request goes out without a token and the API's 401 is what the user sees. A non-MSAL
    // error is a bug (for example in buildSessionFromResult) and is rethrown.
    if (!(err instanceof AuthError)) throw err;
    if (!(err instanceof InteractionRequiredAuthError)) return null;
    try {
      const result = await pca.acquireTokenPopup({
        account: activeAccount,
        scopes: getRequestScopes(),
      });
      if (currentSession) {
        currentSession = buildSessionFromResult(result.account, result, currentSession.storage);
      }
      return ENTRA_API_SCOPE ? result.accessToken : result.idToken;
    } catch (popupErr) {
      // acquireTokenPopup throws an AuthError when the pop-up is blocked, closed or fails;
      // the request then goes out without a token, as above. Anything else is rethrown.
      if (!(popupErr instanceof AuthError)) throw popupErr;
      return null;
    }
  }
}

export async function refreshEntraSession(): Promise<AuthSessionState | null> {
  if (!isEntraFrontendConfigured || !activeAccount) return currentSession;
  // getApiBearerToken returns null when MSAL could not get a token. Say so, rather than
  // returning the old session and letting the caller report a refresh that did not happen.
  const token = await getApiBearerToken(true);
  if (!token) throw new Error('Could not refresh the sign-in token. Try signing in again.');
  return currentSession;
}

export async function signOut(): Promise<void> {
  sessionStorage.removeItem(LOCAL_PREVIEW_KEY);
  const wasEntra = currentSession?.provider === 'entra-external-id';
  currentSession = null;

  if (wasEntra && isEntraFrontendConfigured) {
    const pca = await getMsal();
    const account = activeAccount ?? pca.getAllAccounts()[0] ?? undefined;
    activeAccount = null;
    // A pop-up, like sign-in: MSAL 5 refuses logoutRedirect with memoryStorage. The pop-up
    // returns to the redirect bridge, which closes it.
    await pca.logoutPopup({
      account,
    });
  }
}
