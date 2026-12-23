import { useEffect, useRef, useState } from 'react';
import type { LoadResult } from '../api/recipesApi';
import type { Recipe } from '../types/recipe';
import { errorMessage, isSessionExpired } from '../utils/errors';
import { checkMissedRecipes, mayMissRecipes } from '../utils/missedRecipes';
import type { RecipeChanges } from '../utils/recipeChanges';
import { diffRecipes, withDiff } from '../utils/recipeRefresh';
import {
  CHANGED_ELSEWHERE_MESSAGE,
  DEFAULT_RECIPE_API,
  DELETED_ELSEWHERE_MESSAGE,
  type RecipeMutationContext,
} from './recipeMutationContext';
import type { useRecipes } from './useRecipes';
import { useSessionRuns } from './useSessionRuns';

export const UP_TO_DATE_MESSAGE = 'Your recipes are up to date.';
export const NOT_ALL_CHECKED_MESSAGE = 'Some recipes could not be checked. Refresh again.';

/**
 * After a refresh, more presses read nothing for this long: each read sends the whole list, and
 * the free plan has a daily limit on that.
 */
export const REFRESH_PAUSE_MS = 10_000;

interface UseRefreshRecipesOptions extends RecipeMutationContext {
  recipes: readonly Recipe[];
  /** The recipe whose window is open. */
  selectedRecipe: Recipe | null;
  /** What this tab is changing: useRecipeMutations' `changes`. */
  changes: RecipeChanges;
  readForRefresh: ReturnType<typeof useRecipes>['readForRefresh'];
}

/** What the Refresh button shows and does. */
export interface RecipeRefresh {
  refreshing: boolean;
  /** Why the last refresh failed; null once another one starts. */
  failure: string | null;
  refresh: () => void;
}

/** The same reasons in the same words as for the meal plan and the shopping list (documentSaveErrors). */
function failureReason(error: unknown): string {
  // fetch rejects with a TypeError, worded differently by each browser, when nothing answered.
  if (error instanceof TypeError) return 'The recipe service could not be reached.';
  if (isSessionExpired(error)) {
    return 'Your sign-in could not be renewed. Try again. If that does not help, sign out and sign in again.';
  }
  return errorMessage(error, 'Something went wrong.');
}

/**
 * The refresh the user asks for: brings in what other tabs and devices have added, changed and
 * deleted. What this tab changes meanwhile wins, and an open form is not touched: it is a copy, and
 * its save is still checked against the version it was opened on (useRecipeSave).
 */
export function useRefreshRecipes(options: UseRefreshRecipesOptions): RecipeRefresh {
  const { recipes, versions, changes, captureSession, readForRefresh } = options;
  const api = options.api ?? DEFAULT_RECIPE_API;
  const runs = useSessionRuns(captureSession);
  /** The last refresh that found out everything, and the session it was for. */
  const lastRefresh = useRef<{ endedAt: number; isCurrent: () => boolean } | null>(null);
  const [failure, setFailure] = useState<{ text: string; isCurrent: () => boolean } | null>(null);

  // A refresh ends long after the render its click came from, so it needs what is open then.
  const openRecipe = useRef(options.selectedRecipe);
  useEffect(() => {
    openRecipe.current = options.selectedRecipe;
  });

  /**
   * Shows the differences, the open recipe window's included. The window has to follow the list:
   * its content with the new version would let an edit started there overwrite the other change.
   * `allKnown` is false when it could not be found out of every recipe whether it is still there.
   */
  const apply = (diff: ReturnType<typeof diffRecipes>, etags: LoadResult['etags'], allKnown: boolean) => {
    const { changed, removed, added } = diff;
    versions.recordEach([...changed.values(), ...added], etags);
    for (const id of removed) versions.delete(id);
    options.setRecipes((prev) => withDiff(prev, diff));
    options.setSelectedRecipe((open) => (open && removed.has(open.id) ? null : changed.get(open?.id ?? '') ?? open));
    const openId = openRecipe.current?.id;
    // In one message, because a second one would replace the first.
    const news: string[] = [];
    if (openId !== undefined && removed.has(openId)) news.push(DELETED_ELSEWHERE_MESSAGE);
    else if (openId !== undefined && changed.has(openId)) news.push(CHANGED_ELSEWHERE_MESSAGE);
    if (!allKnown) news.push(NOT_ALL_CHECKED_MESSAGE);
    options.notify(news.join(' ') || UP_TO_DATE_MESSAGE);
  };

  const refreshList = async () => {
    const last = lastRefresh.current;
    if (last?.isCurrent() && performance.now() - last.endedAt < REFRESH_PAUSE_MS) {
      options.notify(UP_TO_DATE_MESSAGE);
      return;
    }
    // A click while one runs is ignored, also before the button shows that it does.
    const run = runs.begin('refresh');
    if (!run) return;
    setFailure(null);
    const before = new Map(recipes.map((recipe) => [recipe.id, { recipe, version: versions.get(recipe.id) }]));
    const changing = changes.watch();
    // Every answer to a write records its version at once, so another version than before, or one
    // for a recipe that was not listed, is this tab's work: a save, an import, a restore.
    const isChangedHere = (id: string) => changing.ids.has(id) || versions.get(id) !== before.get(id)?.version;
    let unknown: ReadonlySet<string> = new Set();
    try {
      const result = await readForRefresh(
        (read, seen) => {
          const isOurs = (id: string) =>
            isChangedHere(id) || unknown.has(id) || (seen.has(id) && !before.has(id));
          apply(diffRecipes(before, read, isOurs), read.etags, unknown.size === 0);
        },
        async (read) => {
          if (!mayMissRecipes(read)) return read;
          const inRead = new Set(read.recipes.map(({ id }) => id));
          const missing = [...before.keys()].filter((id) => !inRead.has(id) && !isChangedHere(id));
          const checked = await checkMissedRecipes(read, missing, (id) => api.getRecipe(id, options.storageMode));
          unknown = checked.unknown;
          return checked.read;
        }
      );
      // With recipes still to check, the next press may go on at once.
      if (result.outcome === 'done' && unknown.size === 0) {
        lastRefresh.current = { endedAt: performance.now(), isCurrent: run.isCurrent };
      }
      if (result.outcome === 'failed' && run.isCurrent()) {
        const text = `Your recipes could not be refreshed. ${failureReason(result.error)}`;
        setFailure({ text, isCurrent: run.isCurrent });
      }
    } finally {
      changing.stop();
      runs.end(run);
    }
  };

  return {
    refreshing: runs.active.has('refresh'),
    // The next person signed in is not told of this one's failure.
    failure: failure?.isCurrent() ? failure.text : null,
    // refreshList never rejects: readForRefresh reports its own errors.
    refresh: () => void refreshList(),
  };
}
