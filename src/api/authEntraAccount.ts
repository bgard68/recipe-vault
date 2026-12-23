// The Microsoft account this page's session belongs to: starting that session, ending it, and removing
// any other account MSAL has stored. Signing in, resuming and signing out (authEntra.ts) decide when;
// getting a token for the account is authEntraToken.ts's business.
import type { AccountInfo, AuthenticationResult } from '@azure/msal-browser';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { endRenewal } from './authRenewal';
import { setCurrentSession } from './authSessionStore';
import {
  createRealMsalClient,
  ENTRA_API_SCOPE,
  forgetStoredEntraSignIn,
  startOverWithMsalClient,
  type CreateMsalClient,
  type MsalClient,
} from './entraClient';
import { forgetKeptPhotos } from './photoStore';
import { sentTokenExpiry } from './tokenExpiry';

let activeAccount: AccountInfo | null = null;

/** The account of this page's session, or null. MSAL's active account can also be one not resumed. */
export function getSessionAccount(): AccountInfo | null {
  return activeAccount;
}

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

/** Starts this page's session for an account whose sign-in was accepted. */
export function startEntraSession(
  account: AccountInfo,
  result: AuthenticationResult,
  storage: StorageMode
): AuthSessionState {
  activeAccount = account;
  const session = buildSessionFromResult(account, result, storage);
  setCurrentSession(session);
  return session;
}

/**
 * Ends the sign-in on this page and removes it from the tab, and the pictures of the account from this
 * device. Microsoft is not told. Every way out of an account comes through here, and so does a start
 * without one (findSignedInAccount).
 */
export function forgetEntraSignIn(): void {
  activeAccount = null;
  setCurrentSession(null);
  endRenewal();
  forgetStoredEntraSignIn();
  // Not waited for: signing out must stay in the click, or the browser blocks Microsoft's pop-up. It
  // reports its own errors.
  void forgetKeptPhotos();
}

/**
 * Removes the accounts that are not the signed-in one. MSAL stores whoever finishes a pop-up before
 * the app sees the answer: in a window that was given up, as another account during a renewal, or
 * after the user signed out.
 */
export async function forgetUnlessSignedIn(pca: MsalClient, accounts: AccountInfo[]): Promise<void> {
  for (const account of accounts) {
    if (account.homeAccountId !== pca.getActiveAccount()?.homeAccountId) await pca.clearCache({ account });
  }
}

export function buildSessionFromResult(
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
