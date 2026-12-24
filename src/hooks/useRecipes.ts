import { useCallback, useEffect, useRef, useState } from 'react';
import { loadRecipes, type LoadResult } from '../api/recipesApi';
import { RecipeVersions } from '../api/recipeVersions';
import { isDomException, isSessionExpired, reportError, requestErrorMessage } from '../utils/errors';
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

/** What came of a read beside the list, with the error of one that failed. */
export type ListRead = { outcome: 'done' | 'dropped' } | { outcome: 'failed'; error: unknown };

/** Given what was read, and the ids that were on the list at any time since the read started. */
type UseListRead = (read: LoadResult, seen: ReadonlySet<string>) => void;
/** Asks for what the read may have missed, before it is used; it can be stopped as the read can. */
type CompleteListRead = (read: LoadResult) => Promise<LoadResult>;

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
  /** The last read beside the list: when it is the one in flight, the list itself is not loading. */
  const besideRead = useRef<AbortController | null>(null);
  /** The refresh the user asked for, while it runs. */
  const askedRead = useRef<Promise<ListRead> | null>(null);

  const abortLoad = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    askedRead.current = null;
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
          setLoadError(requestErrorMessage(err, 'Could not load your recipes.'));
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
   * Reads the list again without anything on screen changing meanwhile, and gives it to `use`. A
   * load that starts, a delete of all recipes and the end of the session stop it, as they stop any
   * load. Never rejects: it reports its own errors.
   */
  const readBeside = async (
    storage: StorageMode,
    action: string,
    use: UseListRead,
    complete?: CompleteListRead
  ): Promise<ListRead> => {
    const controller = new AbortController();
    inFlight.current = controller;
    besideRead.current = controller;
    const seen = new Set(listed.current.map(({ id }) => id));
    seenByRefresh.current = seen;
    const isSessionCurrent = captureSession();
    const isCurrent = () => isSessionCurrent() && !controller.signal.aborted;
    try {
      let res = await load(storage, controller.signal);
      if (!isCurrent()) return { outcome: 'dropped' };
      if (complete) {
        res = await complete(res);
        if (!isCurrent()) return { outcome: 'dropped' };
      }
      use(res, seen);
      return { outcome: 'done' };
    } catch (err) {
      // Stopped, as above: nobody waits for this result, so it is not an error to report.
      if (controller.signal.aborted && isDomException(err, 'AbortError')) return { outcome: 'dropped' };
      // A 401 does not end the session here: the user may have something unsaved, in a form too. A
      // refresh they asked for tells them, and the next request they make gets the same answer.
      reportError(action, err);
      return isCurrent() ? { outcome: 'failed', error: err } : { outcome: 'dropped' };
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

  /**
   * Adds the recipes that another tab or device has added. It only adds: a recipe already listed,
   * or taken off the list while this ran, stays as this tab has it, so no write in flight is undone.
   */
  const refreshRecipes = async (): Promise<RefreshOutcome> => {
    if (askedRead.current) {
      // Waited for, or the caller would ask again and again. Its answer may be older than the
      // caller's question, so it does not count as one.
      await askedRead.current;
      return 'dropped';
    }
    if (!session || inFlight.current) return 'dropped';
    const { outcome } = await readBeside(session.storage, 'Look for new recipes', (res, seen) => {
      const added = res.recipes.filter(({ id }) => !seen.has(id));
      versions.recordEach(added, res.etags);
      setRecipes((prev) => {
        const ids = new Set(prev.map(({ id }) => id));
        return [...prev, ...added.filter(({ id }) => !ids.has(id))];
      });
    });
    return outcome;
  };

  /**
   * The read for a refresh the user asked for (useRefreshRecipes, which decides what changes). It
   * takes the place of refreshRecipes' read, which would only add, but not of a load.
   */
  const readForRefresh = async (use: UseListRead, complete: CompleteListRead): Promise<ListRead> => {
    const isLoading = inFlight.current !== null && inFlight.current !== besideRead.current;
    if (!session || isLoading || askedRead.current) return { outcome: 'dropped' };
    abortLoad();
    const read = readBeside(session.storage, 'Refresh recipes', use, complete);
    askedRead.current = read;
    try {
      return await read;
    } finally {
      if (askedRead.current === read) askedRead.current = null;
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
    readForRefresh,
    clearRecipes,
    cancelLoad,
  };
}
