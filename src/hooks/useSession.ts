import { useCallback, useEffect, useRef, useState } from 'react';
import {
  enterLocalPreview,
  initializeAuth,
  isEntraFrontendConfigured,
  isSignInTimedOut,
  refreshEntraSession,
  signInWithEntra,
  signOut,
} from '../api/authApi';
import { errorMessage, reportError } from '../utils/errors';
import type { AuthSessionState, StorageMode } from '../types/recipe';

interface UseSessionOptions {
  notify: (message: string) => void;
}

/**
 * What the sign-in screen can do. Components get it from useSession rather than importing the
 * auth API, so the API layer stays behind this one seam (test/architecture.test.mjs checks it).
 */
export interface SignInActions {
  /** True when Microsoft Entra sign-in is configured; otherwise only local preview is offered. */
  entraConfigured: boolean;
  /** Signs in with a Microsoft pop-up; onWaiting is called while the API is still waking up. */
  signInWithEntra: (onWaiting?: () => void) => Promise<AuthSessionState>;
  enterLocalPreview: (displayName: string, storage: StorageMode) => AuthSessionState;
  /** True when sign-in failed because its pop-up did not finish in time or was closed. */
  isSignInTimedOut: (err: unknown) => boolean;
}

const SIGN_IN_ACTIONS: SignInActions = {
  entraConfigured: isEntraFrontendConfigured,
  signInWithEntra,
  enterLocalPreview,
  isSignInTimedOut,
};

const SIGN_OUT_INCOMPLETE_MESSAGE =
  'You are signed out of RecipeVault, but signing out of Microsoft did not finish. Your Microsoft account may still be signed in on this browser.';

/**
 * The sign-in state: the start-up check, sign-in, sign-out, the storage mode the backend
 * reports, and the alert shown on the sign-in screen. Also owns the session generation that
 * every request uses to drop replies meant for a previous session.
 */
export function useSession({ notify }: UseSessionOptions) {
  const [authReady, setAuthReady] = useState(false);
  // After a quiet spell the API can take a minute or more to start, and the first check waits
  // for it; after a few seconds, say why instead of leaving "Checking session" unexplained.
  const [slowStart, setSlowStart] = useState(false);
  useEffect(() => {
    if (authReady) return;
    const timer = setTimeout(() => setSlowStart(true), 5000);
    return () => clearTimeout(timer);
  }, [authReady]);
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [storageMode, setStorageMode] = useState<StorageMode>('browser-local');

  // Bumped on every sign-in and sign-out. A request captures it when it starts and drops its
  // result if it changed meanwhile, so a late reply for the previous session (possibly another
  // person on a shared device) can never land in the current one.
  const sessionGen = useRef(0);

  const changeSession = useCallback((next: AuthSessionState | null) => {
    sessionGen.current += 1;
    setSession(next);
  }, []);

  /** Returns a check that is true while the session that was current when it was called still is. */
  const captureSession = useCallback(() => {
    const gen = sessionGen.current;
    return () => gen === sessionGen.current;
  }, []);

  useEffect(() => {
    let active = true;
    initializeAuth()
      .then((res) => {
        if (!active) return;
        if (res.storage) setStorageMode(res.storage);
        changeSession(res.session);
        setAuthReady(true);
      })
      .catch((err) => {
        if (!active) return;
        reportError('Initialize sign-in', err);
        setAlertMessage(errorMessage(err, 'Could not initialize sign-in.'));
        setAuthReady(true);
      });
    return () => {
      active = false;
    };
  }, [changeSession]);

  const handleAuthenticated = (nextSession: AuthSessionState) => {
    setAlertMessage(null);
    setStorageMode(nextSession.storage);
    changeSession(nextSession);
    notify(`Welcome, ${nextSession.displayName}`);
  };

  // The caller clears its own state first; the session is dropped before the request so that
  // anything still in flight for it is discarded.
  const endSession = async () => {
    changeSession(null);
    const isStillSignedOut = captureSession();
    try {
      await signOut();
    } catch (err) {
      // The local session is already cleared above; tell the user the Entra sign-out
      // itself did not complete, so they know their Microsoft session may still be open. The
      // sign-in screen is showing by now, so it goes in that screen's alert (a toast is only
      // drawn while signed in). Once somebody has signed in again it is out of date.
      reportError('Sign out', err);
      if (isStillSignedOut()) setAlertMessage(SIGN_OUT_INCOMPLETE_MESSAGE);
    }
  };

  // A token refresh for the same signed-in user: not a new session, so requests already
  // in flight stay valid and sessionGen is left alone.
  const onSessionUpdated = (next: AuthSessionState) => setSession(next);

  return {
    signIn: SIGN_IN_ACTIONS,
    /** Fetches a fresh token silently; resolves to the updated session (null when signed out). */
    refreshToken: refreshEntraSession,
    authReady,
    slowStart,
    session,
    alertMessage,
    setAlertMessage,
    storageMode,
    setStorageMode,
    changeSession,
    captureSession,
    handleAuthenticated,
    endSession,
    onSessionUpdated,
  };
}
