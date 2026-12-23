import { useEffect, useRef, type RefObject } from 'react';
import type { Recipe } from '../types/recipe';
import type { AppView } from './useAppView';

interface UseViewBehindWindowOptions {
  view: AppView;
  /** The recipe window, the form or a dialog opened from them is on screen. */
  windowOpen: boolean;
  /** How many recipes the user has: fewer than before means that one was deleted. */
  recipeCount: number;
  mainRef: RefObject<HTMLElement | null>;
  /** Goes to the recipes without moving focus, which is in the window. */
  resetView: () => void;
  /** useRecipeFilters' showRecipe. */
  showRecipe: (recipe: Recipe) => boolean;
}

/**
 * The view under the recipe window and the form: it changes to the recipes for a new recipe saved
 * in the form, but not for a copy, whose original stays open. It gets focus when they close and the
 * button that opened them is gone.
 *
 * Returns the `onCreated` of useRecipeMutations.
 */
export function useViewBehindWindow({
  view,
  windowOpen,
  recipeCount,
  mainRef,
  resetView,
  showRecipe,
}: UseViewBehindWindowOptions) {
  // A save ends long after the render its click came from, so it needs the view on screen then.
  const latestView = useRef(view);
  useEffect(() => {
    latestView.current = view;
  });

  const wasOpen = useRef(false);
  const lastCount = useRef(recipeCount);
  useEffect(() => {
    const closed = wasOpen.current && !windowOpen;
    // A delete can end after its window was closed: the card that got focus back is then gone too.
    const removed = !windowOpen && recipeCount < lastCount.current;
    wasOpen.current = windowOpen;
    lastCount.current = recipeCount;
    // By now the window has returned focus to its opener, if that is still on the page.
    if ((closed || removed) && document.activeElement === document.body) {
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [windowOpen, recipeCount, mainRef]);

  return (recipe: Recipe, isCopy = false): boolean => {
    const filtersCleared = showRecipe(recipe);
    if (!filtersCleared || latestView.current === 'recipes') return filtersCleared;
    // The user copied a recipe opened from another view. By now they may have closed its window and
    // gone on in a view, perhaps typing: they stay there, and are not told that the copy is shown.
    // Only a copy can end like that: the form cannot be closed while it saves a new recipe.
    if (isCopy) return false;
    resetView();
    return true;
  };
}
