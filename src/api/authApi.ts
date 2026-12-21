// The sign-in API the app uses: start-up (initializeAuth), sign-out, and the session. It only
// chooses between Entra sign-in (authEntra.ts) and local preview (authLocalPreview.ts), using the
// backend probe (authBackendProbe.ts). Components never import this; they go through useSession.
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { probeBackendStorage, probeUntilAvailable } from './authBackendProbe';
import {
  findSignedInAccount,
  isEntraFrontendConfigured,
  resumeEntraSession,
  signOutOfEntra,
} from './authEntra';
import { forgetLocalPreview, resumeLocalPreview } from './authLocalPreview';
import { getCurrentSession, setCurrentSession } from './authSessionStore';

export { probeBackendStorage } from './authBackendProbe';
export {
  getApiBearerToken,
  isEntraFrontendConfigured,
  isSignInTimedOut,
  refreshEntraSession,
  signInWithEntra,
} from './authEntra';
export { enterLocalPreview } from './authLocalPreview';
export { getCurrentSession } from './authSessionStore';

export async function initializeAuth(): Promise<{
  session: AuthSessionState | null;
  storage: StorageMode;
}> {
  if (isEntraFrontendConfigured) {
    const account = await findSignedInAccount();
    if (!account) {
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
    return { session: await resumeEntraSession(account, probe), storage: probe.storage };
  }

  // Local preview mode (only when Entra External ID env vars are not configured yet)
  const probe = await probeBackendStorage();
  return { session: resumeLocalPreview(probe), storage: probe.storage };
}

export async function signOut(): Promise<void> {
  forgetLocalPreview();
  const wasEntra = getCurrentSession()?.provider === 'entra-external-id';
  setCurrentSession(null);

  if (wasEntra && isEntraFrontendConfigured) {
    await signOutOfEntra();
  }
}
