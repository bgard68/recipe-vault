// MSAL's client for Microsoft Entra External ID: its settings, one instance per page, and what happens
// when the sign-in stored in the tab is damaged. Who is signed in is authEntraAccount.ts's business.
import { PublicClientApplication, type Configuration } from '@azure/msal-browser';
import { reportError } from '../utils/errors';
import { forgetStoredSignIn, forgetUnfinishedPopup } from './authStoredSignIn';

const ENTRA_CLIENT_ID = (import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined)?.trim() ?? '';
const ENTRA_AUTHORITY = (import.meta.env.VITE_ENTRA_AUTHORITY as string | undefined)?.trim() ?? '';
const ENTRA_KNOWN_AUTHORITY =
  (import.meta.env.VITE_ENTRA_KNOWN_AUTHORITY as string | undefined)?.trim() ?? '';

/** The API's scope. Empty when the API takes the ID token instead of an access token. */
export const ENTRA_API_SCOPE = (import.meta.env.VITE_ENTRA_API_SCOPE as string | undefined)?.trim() ?? '';

/** Five minutes: time to create an account and fetch the emailed code. */
const SIGN_IN_POPUP_TIMEOUT_MS = 5 * 60 * 1000;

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

export function getRequestScopes(): string[] {
  if (ENTRA_API_SCOPE) {
    return ['openid', 'profile', 'email', ENTRA_API_SCOPE];
  }
  return ['openid', 'profile', 'email'];
}

/** The part of MSAL's client the app uses. */
export type MsalClient = Pick<
  PublicClientApplication,
  | 'initialize'
  | 'getAllAccounts'
  | 'getActiveAccount'
  | 'setActiveAccount'
  | 'clearCache'
  | 'acquireTokenSilent'
  | 'acquireTokenPopup'
  | 'loginPopup'
  | 'logoutPopup'
>;

export type CreateMsalClient = (config: Configuration) => MsalClient;

export const createRealMsalClient: CreateMsalClient = (config) => new PublicClientApplication(config);

let createMsalClient = createRealMsalClient;
let msalInstance: MsalClient | null = null;
let initPromise: Promise<MsalClient> | null = null;

/** Only for replaceMsalClientForTests in authEntraAccount.ts: the next getMsal builds its client with `create`. */
export function startOverWithMsalClient(create: CreateMsalClient): void {
  createMsalClient = create;
  msalInstance = null;
  initPromise = null;
}

/** The client if getMsal has already opened it, for callers that must not wait. */
export function openedMsal(): MsalClient | null {
  return msalInstance;
}

export async function getMsal(): Promise<MsalClient> {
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
      // sessionStorage belongs to this tab and survives a reload; closing the tab removes it. MSAL
      // writes the account and its access, ID and refresh tokens there as plain text, so any script
      // that runs on this page could read them: the CSP in staticwebapp.config.json, which allows
      // only the app's own scripts, is what stands in the way. MSAL encrypts localStorage, but every
      // tab would share it, it outlives the tab, and the key would be in a cookie next to it.
      // Without the refresh token (MSAL's storeInCache) a reload would still work, but renewing after
      // about an hour would need Microsoft's cookies in a hidden frame, which many browsers block, or
      // a pop-up. Microsoft ends a web page's refresh token 24 hours after sign-in, renewed or not.
      cacheLocation: 'sessionStorage',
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
    forgetUnfinishedPopup();
    msalInstance = await openMsal(config);
    return msalInstance;
  })();

  return initPromise;
}

async function openMsal(config: Configuration): Promise<MsalClient> {
  try {
    const pca = createMsalClient(config);
    await pca.initialize();
    // Read here, so that damaged data shows itself now and not in the middle of something else.
    pca.getAllAccounts();
    return pca;
  } catch (err) {
    // MSAL parses its own lists of accounts and tokens unguarded: damaged ones throw a SyntaxError or
    // a TypeError, and storage that is full a CacheError, on every load until the tab is closed. So
    // what is stored goes, and this page keeps the sign-in in memory. A failure that has nothing to
    // do with storage, such as a wrong setting, happens again just below and is not caught. Only the
    // error's name is logged: a SyntaxError quotes the data, and with it the account's id.
    reportError('Read the stored sign-in', err instanceof Error ? err.name : typeof err);
    forgetStoredEntraSignIn();
    const pca = createMsalClient({ ...config, cache: { cacheLocation: 'memoryStorage' } });
    await pca.initialize();
    return pca;
  }
}

/** Removes what MSAL stored for this app from the tab. */
export function forgetStoredEntraSignIn(): void {
  forgetStoredSignIn(ENTRA_CLIENT_ID);
}
