import { useCallback, useEffect, useRef, useState } from 'react';
import {
  endExpiredSession,
  enterLocalPreview,
  hasStoredSignIn,
  initializeAuth,
  isDemoSession,
  isEntraFrontendConfigured,
  isSignInTimedOut,
  openDemo,
  refreshEntraSession,
  signInWithEntra,
  signOut,
  subscribeToSessionUpdates,
  subscribeToSignOutElsewhere,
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
  /**
   * Signs in with a Microsoft pop-up; onWaiting is called while the API is still waking up, and
   * onWindowDone once Microsoft has answered. A second call replaces the first, which then rejects.
   */
  signInWithEntra: (onWaiting?: () => void, onWindowDone?: () => void) => Promise<AuthSessionState>;
  enterLocalPreview: (displayName: string, storage: StorageMode) => AuthSessionState;
  /** True when sign-in failed because its pop-up did not finish in time or was closed. */
  isSignInTimedOut: (err: unknown) => boolean;
  /** Loads the page again as the public demo; offered only when Entra is configured. */
  openDemo: () => void;
}

const SIGN_IN_ACTIONS: SignInActions = {
  entraConfigured: isEntraFrontendConfigured,
  signInWithEntra,
  enterLocalPreview,
  isSignInTimedOut,
  openDemo,
};

const SESSION_EXPIRED_MESSAGE =
  'Your session expired. Please sign in again. On a shared computer, your Microsoft account may still be signed in.';

const SIGN_OUT_INCOMPLETE_MESSAGE =
  'You are signed out of RecipeVault, but signing out of Microsoft did not finish. Your Microsoft account may still be signed in on this browser.';

const SIGNED_OUT_ELSEWHERE_MESSAGE =
  'You signed out in another tab, so this tab is signed out too. Anything not saved here is lost.';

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
  // The start-up check failed, and this tab still holds the sign-in.
  const [notResumed, setNotResumed] = useState(false);

  // Bumped on every sign-in and sign-out. A request captures it when it starts and drops its
  // result if it changed meanwhile, so a late reply for the previous session (possibly another
  // person on a shared device) can never land in the current one.
  const sessionGen = useRef(0);

  const changeSession = useCallback((next: AuthSessionState | null) => {
    sessionGen.current += 1;
    setSession(next);
    setNotResumed(false);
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
        if (res.expired) setAlertMessage(SESSION_EXPIRED_MESSAGE);
        setAuthReady(true);
      })
      .catch((err) => {
        if (!active) return;
        reportError('Initialize sign-in', err);
        setAlertMessage(errorMessage(err, 'Could not initialize sign-in.'));
        setNotResumed(hasStoredSignIn());
        setAuthReady(true);
      });
    return () => {
      active = false;
    };
  }, [changeSession]);

  // MSAL renews the token by itself during a request, and only the API layer knows. Every request
  // reports the token it used, so an expiry that did not change keeps the same object and renders
  // nothing. A session that has ended here stays ended.
  useEffect(
    () =>
      subscribeToSessionUpdates(({ userId, tokenExpiresAt }) =>
        setSession((shown) =>
          shown?.userId === userId && shown.tokenExpiresAt !== tokenExpiresAt ? { ...shown, tokenExpiresAt } : shown
        )
      ),
    []
  );

  // At once, even with a form open: whoever signed out may be about to leave a shared computer.
  useEffect(
    () =>
      subscribeToSignOutElsewhere(() => {
        changeSession(null);
        setAlertMessage(SIGNED_OUT_ELSEWHERE_MESSAGE);
      }),
    [changeSession]
  );

  const handleAuthenticated = (nextSession: AuthSessionState) => {
    setAlertMessage(null);
    setStorageMode(nextSession.storage);
    changeSession(nextSession);
    notify(`Welcome, ${nextSession.displayName}`);
  };

  /**
   * The API answered that the sign-in is no longer valid. Ended here and in the API layer in one
   * step, so a late reply is dropped here and a late resend or renewal is refused there. That
   * refusal is worded for a sign-out, but only the log sees it: what it would be shown in belongs
   * to the session that just ended.
   */
  const expireSession = useCallback(() => {
    endExpiredSession();
    changeSession(null);
    setAlertMessage(SESSION_EXPIRED_MESSAGE);
  }, [changeSession]);

  // The session is dropped before the request, so that anything still in flight for it is
  // discarded.
  const endSession = async () => {
    changeSession(null);
    setAlertMessage(null);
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

  const isDemo = isDemoSession(session);

  return {
    signIn: SIGN_IN_ACTIONS,
    /** The public demo: recipes in this browser only, no account. */
    isDemo,
    /** Fetches a fresh token silently; resolves to the updated session (null when signed out). */
    refreshToken: refreshEntraSession,
    authReady,
    slowStart,
    session,
    alertMessage,
    /** What the user can do about a stored sign-in that could not be resumed; null without one. */
    stillSignedIn: notResumed
      ? { tryAgain: () => window.location.reload(), signOut: () => void endSession() }
      : null,
    // Every call for the user's own recipes picks the API or this browser by this mode, so no caller of
    // setStorageMode can make the demo send one. What the demo does read from the API are the public
    // recipes (usePublicRecipes), which are the same for everybody.
    storageMode: isDemo ? 'browser-local' : storageMode,
    setStorageMode,
    captureSession,
    expireSession,
    handleAuthenticated,
    endSession,
    onSessionUpdated,
  };
}
