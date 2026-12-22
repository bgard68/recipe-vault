import { useEffect, useRef, type RefObject } from 'react';
import type { Recipe } from '../types/recipe';
import type { AppView } from './useAppView';

interface UseViewBehindWindowOptions {
  view: AppView;
  /** The recipe window, the form or a dialog opened from them is on screen. */
  windowOpen: boolean;
  mainRef: RefObject<HTMLElement | null>;
  /** Goes to the recipes without moving focus, which is in the window. */
  resetView: () => void;
  /** useRecipeFilters' showRecipe. */
  showRecipe: (recipe: Recipe) => boolean;
}

/**
 * The view under the recipe window and the form: it changes to the recipes for a recipe saved
 * there, and gets focus when they close and the button that opened them is gone.
 *
 * Returns the `onCreated` of useRecipeSave.
 */
export function useViewBehindWindow({ view, windowOpen, mainRef, resetView, showRecipe }: UseViewBehindWindowOptions) {
  // A save ends long after the render its click came from, so it needs what is on screen then.
  const latest = useRef({ view, windowOpen });
  useEffect(() => {
    latest.current = { view, windowOpen };
  });

  const wasOpen = useRef(false);
  useEffect(() => {
    const closed = wasOpen.current && !windowOpen;
    wasOpen.current = windowOpen;
    // By now the window has returned focus to its opener, if that is still on the page.
    if (closed && document.activeElement === document.body) mainRef.current?.focus({ preventScroll: true });
  }, [windowOpen, mainRef]);

  return (recipe: Recipe): boolean => {
    const filtersCleared = showRecipe(recipe);
    if (!filtersCleared || latest.current.view === 'recipes') return filtersCleared;
    // The user closed the window and went on in another view, perhaps typing: they stay there, and
    // are not told that the recipe is shown.
    if (!latest.current.windowOpen) return false;
    resetView();
    return true;
  };
}
