import { useCallback, useEffect, useRef, useState } from 'react';
import { loadRecipes } from '../api/recipesApi';
import { RecipeVersions } from '../api/recipeVersions';
import { errorMessage, isDomException, isSessionExpired, reportError } from '../utils/errors';
import type { AuthSessionState, Recipe, StorageMode } from '../types/recipe';

interface UseRecipesOptions {
  authReady: boolean;
  session: AuthSessionState | null;
  setStorageMode: (mode: StorageMode) => void;
  /** Ends the session and says why on the sign-in screen. */
  expireSession: () => void;
  captureSession: () => () => boolean;
  /** Replaceable for tests; production loads through the API client. */
  load?: typeof loadRecipes;
}

/** What came of refreshRecipes. 'dropped': something else took its place, so nothing is known. */
export type RefreshOutcome = 'done' | 'failed' | 'dropped';

/**
 * The signed-in user's recipe list: loading it whenever the session changes, and its state.
 * Also owns `versions`, each recipe's entity tag as last read, which the mutation hooks send
 * back in If-Match and update from every response.
 */
export function useRecipes({
  authReady,
  session,
  setStorageMode,
  expireSession,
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
          expireSession();
          versions.clear();
          setRecipes([]);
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
    [abortLoad, captureSession, expireSession, setStorageMode, load, versions]
  );

  const listed = useRef(recipes);
  /** The ids that were on the list at any time since the last refresh started. */
  const seenByRefresh = useRef(new Set<string>());
  useEffect(() => {
    listed.current = recipes;
    for (const { id } of recipes) seenByRefresh.current.add(id);
  }, [recipes]);

  /**
   * Reads the list again without anything on screen changing meanwhile, and adds the recipes that
   * another tab or device has added. It only adds: a recipe already listed, or taken off the list
   * while this ran, stays as this tab has it, so no write in flight is undone. A load that starts,
   * a delete of all recipes and the end of the session stop it, as they stop any load.
   */
  const refreshRecipes = async (): Promise<RefreshOutcome> => {
    if (!session || inFlight.current) return 'dropped';
    const controller = new AbortController();
    inFlight.current = controller;
    const seen = new Set(listed.current.map(({ id }) => id));
    seenByRefresh.current = seen;
    const isSessionCurrent = captureSession();
    const isCurrent = () => isSessionCurrent() && !controller.signal.aborted;
    try {
      const res = await load(session.storage, controller.signal);
      if (!isCurrent()) return 'dropped';
      const added = res.recipes.filter(({ id }) => !seen.has(id));
      versions.recordEach(added, res.etags);
      setRecipes((prev) => {
        const ids = new Set(prev.map(({ id }) => id));
        return [...prev, ...added.filter(({ id }) => !ids.has(id))];
      });
      return 'done';
    } catch (err) {
      // Stopped, as above: nobody waits for this result, so it is not an error to report.
      if (controller.signal.aborted && isDomException(err, 'AbortError')) return 'dropped';
      // A 401 does not end the session here: the user did not ask for this read, and may have
      // something unsaved. The next request they do make gets the same answer.
      reportError('Look for new recipes', err);
      return isCurrent() ? 'failed' : 'dropped';
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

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

  /** Empties the list and forgets its error when the session ends; stops any load. */
  const clearRecipes = () => {
    abortLoad();
    versions.clear();
    setRecipes([]);
    setLoadError(null);
  };

  /**
   * Drops the load in flight, if any, because the list is already known: all recipes were
   * deleted, and a load that read the recipes before that would bring them back on screen. The
   * aborted load no longer sets any state, so `loading` is cleared here.
   */
  const cancelLoad = () => {
    abortLoad();
    setLoading(false);
    setLoadError(null);
  };

  return {
    recipes,
    setRecipes,
    versions,
    loading,
    loadError,
    fetchUserRecipes,
    refreshRecipes,
    clearRecipes,
    cancelLoad,
  };
}
