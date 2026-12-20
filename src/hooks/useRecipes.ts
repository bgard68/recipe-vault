import { useCallback, useEffect, useRef, useState } from 'react';
import { loadRecipes } from '../api/recipesApi';
import { errorMessage, isSessionExpired, reportError } from '../utils/errors';
import type { AuthSessionState, Recipe, StorageMode } from '../types/recipe';

interface UseRecipesOptions {
  authReady: boolean;
  session: AuthSessionState | null;
  setStorageMode: (mode: StorageMode) => void;
  setAlertMessage: (message: string | null) => void;
  changeSession: (next: AuthSessionState | null) => void;
  captureSession: () => () => boolean;
}

/** The signed-in user's recipe list: loading it whenever the session changes, and its state. */
export function useRecipes({
  authReady,
  session,
  setStorageMode,
  setAlertMessage,
  changeSession,
  captureSession,
}: UseRecipesOptions) {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Bumped on every recipe load, so only the newest load updates the list.
  const loadSeq = useRef(0);

  const fetchUserRecipes = useCallback(
    async (mode: StorageMode) => {
      const seq = ++loadSeq.current;
      const isSessionCurrent = captureSession();
      const isCurrent = () => seq === loadSeq.current && isSessionCurrent();
      setLoading(true);
      setLoadError(null);
      try {
        const res = await loadRecipes(mode);
        if (!isCurrent()) return;
        setRecipes(res.recipes);
        setStorageMode(res.storage);
      } catch (err) {
        reportError('Load recipes', err);
        if (!isCurrent()) return;
        if (isSessionExpired(err)) {
          // Only a 401 means the sign-in is no longer valid.
          changeSession(null);
          setRecipes([]);
          setAlertMessage('Your session expired. Please sign in again.');
        } else {
          // A 500, a timeout or the network says nothing about the session: stay signed in
          // and offer a retry.
          setLoadError(errorMessage(err, 'Could not load your recipes.'));
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [captureSession, changeSession, setAlertMessage, setStorageMode]
  );

  useEffect(() => {
    if (!authReady) return;
    if (!session) {
      setRecipes([]);
      setLoading(false);
      return;
    }
    // fetchUserRecipes catches and reports every error itself.
    void fetchUserRecipes(session.storage);
  }, [authReady, session?.userId, session?.storage, fetchUserRecipes]);

  /** Empties the list on sign-out, before the session itself is dropped. */
  const clearRecipes = () => {
    setRecipes([]);
    setLoadError(null);
  };

  return { recipes, setRecipes, loading, loadError, fetchUserRecipes, clearRecipes };
}
