import { useCallback, useEffect, useRef, useState } from 'react';
import { loadRecipes } from '../api/recipesApi';
import { RecipeVersions } from '../api/recipeVersions';
import { errorMessage, isDomException, isSessionExpired, reportError } from '../utils/errors';
import type { AuthSessionState, Recipe, StorageMode } from '../types/recipe';

interface UseRecipesOptions {
  authReady: boolean;
  session: AuthSessionState | null;
  setStorageMode: (mode: StorageMode) => void;
  setAlertMessage: (message: string | null) => void;
  changeSession: (next: AuthSessionState | null) => void;
  captureSession: () => () => boolean;
  /** Replaceable for tests; production loads through the API client. */
  load?: typeof loadRecipes;
}

/**
 * The signed-in user's recipe list: loading it whenever the session changes, and its state.
 * Also owns `versions`, each recipe's entity tag as last read, which the mutation hooks send
 * back in If-Match and update from every response.
 */
export function useRecipes({
  authReady,
  session,
  setStorageMode,
  setAlertMessage,
  changeSession,
  captureSession,
  load = loadRecipes,
}: UseRecipesOptions) {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Not React state: nothing renders from it, and every handler must see the latest versions at
  // once, not after a re-render. One instance for the life of the hook.
  const [versions] = useState(() => new RecipeVersions());

  // Bumped on every recipe load, so only the newest load updates the list.
  const loadSeq = useRef(0);
  // The load in flight. Aborted when a newer load starts, on sign-out and on unmount, so a load
  // nobody will use stops sending requests and waiting between retries.
  const inFlight = useRef<AbortController | null>(null);

  const abortLoad = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  const fetchUserRecipes = useCallback(
    async (mode: StorageMode) => {
      abortLoad();
      const controller = new AbortController();
      inFlight.current = controller;
      const seq = ++loadSeq.current;
      const isSessionCurrent = captureSession();
      const isCurrent = () => seq === loadSeq.current && isSessionCurrent() && !controller.signal.aborted;
      setLoading(true);
      setLoadError(null);
      try {
        const res = await load(mode, controller.signal);
        if (!isCurrent()) return;
        versions.replaceAll(res.etags);
        setRecipes(res.recipes);
        setStorageMode(res.storage);
      } catch (err) {
        // The load was aborted (a newer load, sign-out or unmount): fetchWithRetry rethrows the
        // abort reason, an AbortError DOMException. Nobody wants this result any more, so it
        // sets no state and is not an error to report. Any other failure is handled below.
        if (controller.signal.aborted && isDomException(err, 'AbortError')) return;
        reportError('Load recipes', err);
        if (!isCurrent()) return;
        if (isSessionExpired(err)) {
          // Only a 401 means the sign-in is no longer valid.
          changeSession(null);
          versions.clear();
          setRecipes([]);
          setAlertMessage('Your session expired. Please sign in again.');
        } else {
          // A 500, a timeout or the network says nothing about the session: stay signed in
          // and offer a retry.
          setLoadError(errorMessage(err, 'Could not load your recipes.'));
        }
      } finally {
        if (inFlight.current === controller) inFlight.current = null;
        if (isCurrent()) setLoading(false);
      }
    },
    [abortLoad, captureSession, changeSession, setAlertMessage, setStorageMode, load, versions]
  );

  // Unmount: the list is gone, so is any load for it.
  useEffect(() => abortLoad, [abortLoad]);

  useEffect(() => {
    if (!authReady) return;
    if (!session) {
      abortLoad();
      versions.clear();
      setRecipes([]);
      setLoading(false);
      return;
    }
    // fetchUserRecipes catches and reports every error itself.
    void fetchUserRecipes(session.storage);
  }, [authReady, session?.userId, session?.storage, fetchUserRecipes, abortLoad, versions]);

  /** Empties the list on sign-out, before the session itself is dropped; stops any load. */
  const clearRecipes = () => {
    abortLoad();
    versions.clear();
    setRecipes([]);
    setLoadError(null);
  };

  /**
   * Drops the load in flight, if any, because the list is already known: "delete all my recipes"
   * succeeded, and a load that read the recipes before that would bring them back on screen. The
   * aborted load no longer sets any state, so `loading` is cleared here.
   */
  const cancelLoad = () => {
    abortLoad();
    setLoading(false);
    setLoadError(null);
  };

  return { recipes, setRecipes, versions, loading, loadError, fetchUserRecipes, clearRecipes, cancelLoad };
}
