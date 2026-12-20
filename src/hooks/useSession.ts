import { useCallback, useEffect, useRef, useState } from 'react';
import { initializeAuth, signOut } from '../api/authApi';
import { errorMessage, reportError } from '../utils/errors';
import type { AuthSessionState, StorageMode } from '../types/recipe';

interface UseSessionOptions {
  notify: (message: string) => void;
}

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
        setStorageMode(res.storage);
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
    try {
      await signOut();
    } catch (err) {
      // The local session is already cleared above; tell the user the Entra sign-out
      // itself did not complete, so they know their Microsoft session may still be open.
      reportError('Sign out', err);
      notify(errorMessage(err, 'Could not finish signing out of Microsoft Entra'));
    }
  };

  // A token refresh for the same signed-in user: not a new session, so requests already
  // in flight stay valid and sessionGen is left alone.
  const onSessionUpdated = (next: AuthSessionState) => setSession(next);

  return {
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
