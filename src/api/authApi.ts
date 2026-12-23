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
  findSignedInAccount,
  isEntraFrontendConfigured,
  resumeEntraSession,
  signOutOfEntra,
} from './authEntra';
import { forgetLocalPreview, resumeLocalPreview } from './authLocalPreview';
import { getCurrentSession, setCurrentSession } from './authSessionStore';

export { probeBackendStorage } from './authBackendProbe';
export { isDemoSession, openDemo } from './authDemo';
export {
  getApiBearerToken,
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
      // Before the wake-up check: the demo sends the API nothing. Looking for an account makes no
      // network request either: it reads what MSAL holds in memory, and MSAL only asks the browser
      // whether Microsoft's sign-in extension is installed.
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
      throw new Error('The recipe service is not responding. Wait a minute, then reload the page to try again.');
    }
    return { session: await resumeEntraSession(account, probe), storage: probe.storage };
  }

  // Local preview mode (only when Entra External ID env vars are not configured yet)
  const probe = await probeBackendStorage();
  return { session: resumeLocalPreview(probe), storage: probe.storage };
}

/**
 * Ends a session the API no longer accepts, so requests and token renewals still running for it are
 * refused as after a sign-out. Nobody chose to sign out, so Microsoft is not told and no pop-up
 * opens. MSAL keeps the old account in memory until the page reloads, but the next sign-in makes
 * its own account the active one.
 */
export function endExpiredSession(): void {
  setCurrentSession(null);
}

export async function signOut(): Promise<void> {
  if (isDemoSession(getCurrentSession())) {
    // Leaving the demo: there is no account, so nothing to tell Microsoft.
    setCurrentSession(null);
    removeDemoLink();
    return;
  }

  forgetLocalPreview();
  const wasEntra = getCurrentSession()?.provider === 'entra-external-id';
  setCurrentSession(null);

  if (wasEntra && isEntraFrontendConfigured) {
    await signOutOfEntra();
  }
}
