import {
  AuthError,
  InteractionRequiredAuthError,
  PublicClientApplication,
  type AccountInfo,
  type AuthenticationResult,
  type Configuration,
} from '@azure/msal-browser';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { isDomException } from '../utils/errors';

const ENTRA_CLIENT_ID = (import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined)?.trim() ?? '';
const ENTRA_AUTHORITY = (import.meta.env.VITE_ENTRA_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_KNOWN_AUTHORITY =
  (import.meta.env.VITE_ENTRA_KNOWN_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_API_SCOPE = (import.meta.env.VITE_ENTRA_API_SCOPE as string | undefined)?.trim() ?? '';
const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '').replace(/\/+$/, '');

const LOCAL_PREVIEW_KEY = 'recipe-vault.local-preview.v1';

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
      redirectUri: window.location.origin,
      postLogoutRedirectUri: window.location.origin,
    },
    cache: {
      // memoryStorage keeps ALL tokens strictly in RAM — never written to sessionStorage or localStorage.
      cacheLocation: 'memoryStorage',
      storeAuthStateInCookie: false,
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

function decodeJwtExpiry(jwt: string): string | null {
  try {
    const payloadSeg = jwt.split('.')[1];
    if (!payloadSeg) return null;
    const json = atob(payloadSeg.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as { exp?: number };
    return typeof payload.exp === 'number'
      ? new Date(payload.exp * 1000).toISOString()
      : null;
  } catch (err) {
    // atob throws an InvalidCharacterError DOMException, JSON.parse SyntaxError, and
    // toISOString RangeError (an out-of-range exp) on a malformed token. The expiry is shown
    // in the UI only; the API verifies the token itself, so "unknown" (null) is safe.
    // Anything else is a bug and is rethrown.
    if (
      !(
        err instanceof SyntaxError ||
        err instanceof RangeError ||
        isDomException(err, 'InvalidCharacterError')
      )
    ) {
      throw err;
    }
    return null;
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
  const expiresAt =
    (result.expiresOn ? result.expiresOn.toISOString() : null) ??
    decodeJwtExpiry(token);

  return {
    userId: claims.oid || claims.sub || account.localAccountId,
    email,
    displayName: account.name || email.split('@')[0] || 'Chef',
    provider: 'entra-external-id',
    storage,
    tokenExpiresAt: expiresAt,
  };
}

export async function probeBackendStorage(): Promise<{
  apiAvailable: boolean;
  storage: StorageMode;
}> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/health`);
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
    // browser-only preview storage by design, and the UI shows which storage is in use.
    // Anything else is a bug and is rethrown.
    if (!(err instanceof TypeError || err instanceof SyntaxError)) throw err;
    return { apiAvailable: false, storage: 'browser-local' };
  }
}

export function getCurrentSession(): AuthSessionState | null {
  return currentSession;
}

/** Delays between health checks while the API starts: about 30 seconds in all. */
const API_START_RETRY_DELAYS_MS = [2000, 4000, 8000, 16000];

async function probeUntilAvailable(): Promise<{ apiAvailable: boolean; storage: StorageMode }> {
  let probe = await probeBackendStorage();
  for (const delayMs of API_START_RETRY_DELAYS_MS) {
    if (probe.apiAvailable) break;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    probe = await probeBackendStorage();
  }
  return probe;
}

export async function initializeAuth(): Promise<{
  session: AuthSessionState | null;
  storage: StorageMode;
}> {
  if (isEntraFrontendConfigured) {
    const pca = await getMsal();
    const redirectResult = await pca.handleRedirectPromise();
    const account = redirectResult?.account ?? pca.getAllAccounts()[0] ?? null;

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
      const tokenResult =
        redirectResult ??
        (await pca.acquireTokenSilent({
          account,
          scopes: getRequestScopes(),
        }));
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

export async function signInWithEntra(): Promise<void> {
  const pca = await getMsal();
  await pca.loginRedirect({
    scopes: getRequestScopes(),
  });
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
    // acquireTokenSilent throws an MSAL AuthError. InteractionRequiredAuthError starts a
    // redirect sign-in; any other AuthError (network, cache) returns null, so the request goes
    // out without a token and the API's 401 is what the user sees. A non-MSAL error is a bug
    // (for example in buildSessionFromResult) and is rethrown.
    if (!(err instanceof AuthError)) throw err;
    if (err instanceof InteractionRequiredAuthError) {
      await pca.acquireTokenRedirect({
        account: activeAccount,
        scopes: getRequestScopes(),
      });
    }
    return null;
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
    await pca.logoutRedirect({
      account,
      postLogoutRedirectUri: window.location.origin,
    });
  }
}
