// The sign-in API the app uses: start-up (initializeAuth), sign-out, and the session. It only
// chooses between Entra sign-in (authEntra.ts), the public demo (authDemo.ts) and local preview
// (authLocalPreview.ts), using the backend probe (authBackendProbe.ts). Components never import
// this; they go through useSession.
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { reportError } from '../utils/errors';
import { API_PROBE_TIMEOUT_MS } from './apiWakeup';
import { probeBackendStorage, probeUntilAvailable } from './authBackendProbe';
import { isDemoLink, isDemoSession, removeDemoLink, startDemo } from './authDemo';
import {
  endWithOtherTabs,
  findSignedInAccount,
  forgetEntraSignIn,
  hasStoredSignIn,
  isEntraFrontendConfigured,
  resumeEntraSession,
  signOutOfEntra,
} from './authEntra';
import { forgetLocalPreview, resumeLocalPreview } from './authLocalPreview';
import { getCurrentSession, setCurrentSession } from './authSessionStore';
import { forgetKeptPhotos } from './photoStore';

export { probeBackendStorage } from './authBackendProbe';
export { isDemoSession, openDemo } from './authDemo';
export {
  getApiBearerToken,
  hasStoredSignIn,
  isEntraFrontendConfigured,
  isSignInTimedOut,
  refreshEntraSession,
  signInWithEntra,
} from './authEntra';
export { enterLocalPreview } from './authLocalPreview';
export { getCurrentSession, subscribeToSessionUpdates } from './authSessionStore';

/**
 * Starts waking a sleeping API while the user signs in. Its answer is not used: signInWithEntra
 * checks the API again, waits for it, and stops with a message if it stays down.
 */
async function wakeApiInBackground(): Promise<void> {
  try {
    await probeBackendStorage(API_PROBE_TIMEOUT_MS);
  } catch (err) {
    // probeBackendStorage already turns "no API", "not yet" and a bad answer into a result, so
    // only a bug throws here. It must not block or fail the sign-in screen, which does not
    // depend on this check, so it goes to the console for a developer and no further.
    reportError('Wake the recipe service', err);
  }
}

/** `storage` is null when it is not known yet: signing in with Entra finds it out. */
interface StartUp {
  session: AuthSessionState | null;
  storage: StorageMode | null;
  /** The sign-in stored in this tab is no longer accepted, and was removed. */
  expired?: boolean;
}

let startingUp: Promise<StartUp> | null = null;

/**
 * A call during a start-up joins it. React's StrictMode makes two in development, and each of them
 * would start a session: the one the app dropped could end the one on screen by finishing last.
 */
export async function initializeAuth(): Promise<StartUp> {
  startingUp ??= startUp().finally(() => {
    startingUp = null;
  });
  return startingUp;
}

async function startUp(): Promise<StartUp> {
  if (isEntraFrontendConfigured) {
    const account = await findSignedInAccount();
    if (!account) {
      // Before the wake-up check: the demo does not wait for the API, and sends it nothing of the
      // visitor's (publicRecipesStore.ts only reads from it). Looking for an account makes no network
      // request: it reads what MSAL stored in this tab, and MSAL only asks the browser whether
      // Microsoft's sign-in extension is installed.
      if (isDemoLink()) {
        const demo = startDemo();
        return { session: demo, storage: demo.storage };
      }
      // Not awaited, so the sign-in screen shows at once; it handles its own errors.
      void wakeApiInBackground();
      return { session: null, storage: null };
    }

    // An account wins over a demo link, now and on the next reload.
    removeDemoLink();

    // A signed-in user's recipes live behind the API, so falling back to browser-only storage
    // here would save their changes where they never reach their account. The API on App
    // Service F1 unloads when idle and can be slow to answer its first request, so wait for it
    // before giving up, and then fail loudly instead.
    const probe = await probeUntilAvailable();
    if (!probe.apiAvailable) {
      // A duplicate of this tab was signed out meanwhile, which signed this one out too.
      if (!hasStoredSignIn()) return { session: null, storage: null };
      throw new Error(
        'You are still signed in on this tab, but the recipe service is not responding. Wait a minute, then try again.'
      );
    }
    const resumed = await resumeEntraSession(account, probe);
    if (resumed === 'expired') return { session: null, storage: probe.storage, expired: true };
    return { session: resumed, storage: probe.storage };
  }

  // Local preview mode (only when Entra External ID env vars are not configured yet)
  const probe = await probeBackendStorage();
  const resumed = resumeLocalPreview(probe);
  if (!resumed) await forgetKeptPhotos();
  return { session: resumed, storage: probe.storage };
}

/**
 * Ends a session the API no longer accepts, so requests and token renewals still running for it are
 * refused as after a sign-out. Nobody chose to sign out, so Microsoft is not told and no pop-up
 * opens. The account and its tokens are removed from the tab, or the next reload would sign it back
 * in and the demo could not be opened.
 */
export function endExpiredSession(): void {
  forgetEntraSignIn();
}

/**
 * Calls `onEnded` once a sign-out in a duplicate of this tab has ended the sign-in here as well.
 * Returns the way to stop. Only Microsoft sign-in has duplicates to tell.
 */
export function subscribeToSignOutElsewhere(onEnded: () => void): () => void {
  return isEntraFrontendConfigured ? endWithOtherTabs(onEnded) : () => undefined;
}

export async function signOut(): Promise<void> {
  if (isDemoSession(getCurrentSession())) {
    // Leaving the demo: there is no account, so nothing to tell Microsoft.
    setCurrentSession(null);
    removeDemoLink();
    return;
  }

  // Without a session there can still be a stored sign-in, one that could not be resumed.
  if (isEntraFrontendConfigured && (getCurrentSession()?.provider === 'entra-external-id' || hasStoredSignIn())) {
    // Not forgetLocalPreview as well: it throws when the browser blocks sessionStorage, and
    // Microsoft would then not be told.
    await signOutOfEntra();
    return;
  }
  forgetLocalPreview();
  setCurrentSession(null);
  await forgetKeptPhotos();
}
