import { useCallback, useEffect, useRef, useState } from 'react';
import { startBackSteps } from '../utils/backSteps';
import { keepPageAtTop } from '../utils/keepPageAtTop';
import { useBackStep } from './useBackStep';

export type AppView = 'recipes' | 'meal-plan' | 'shopping-list' | 'manage-demo';

/** In the order of the view row. "Manage demo" is not in it: the site's owner opens it from the header. */
export const APP_VIEWS: readonly AppView[] = ['recipes', 'meal-plan', 'shopping-list'];

export const VIEW_NAMES: Record<AppView, string> = {
  recipes: 'Recipes',
  'meal-plan': 'Meal plan',
  'shopping-list': 'Shopping list',
  'manage-demo': 'Manage demo',
};

/**
 * Which view is on screen. After the user changes it, focus goes to the main area, whose label is
 * the view's name, and the page to its top. Not on first load, nor when the view is reset.
 */
export function useAppView() {
  const [view, setView] = useState<AppView>('recipes');
  const mainRef = useRef<HTMLElement>(null);
  const changedByUser = useRef(false);
  /** How often goToRecipes was called. */
  const [arrivals, setArrivals] = useState(0);

  const changeView = (next: AppView) => {
    if (next === view) return;
    changedByUser.current = true;
    setView(next);
  };

  // The browser's Back goes from the other views to the recipes, and only from there out of the app.
  useEffect(startBackSteps, []);
  useBackStep(() => changeView('recipes'), view !== 'recipes');

  /** For the end of a session: the next person starts at the recipes. */
  const resetView = useCallback(() => {
    changedByUser.current = false;
    setView('recipes');
  }, []);

  useEffect(() => {
    if (!changedByUser.current) return;
    changedByUser.current = false;
    mainRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [view]);

  /**
   * For what closes a window to show the recipes: focus goes to the main area and the page to its top
   * also when they were the view already. The window has by then given focus back to its opener, which
   * can be far down the list.
   */
  const goToRecipes = () => {
    setView('recipes');
    setArrivals((n) => n + 1);
  };

  useEffect(() => {
    if (arrivals === 0) return;
    mainRef.current?.focus({ preventScroll: true });
    return keepPageAtTop();
  }, [arrivals]);

  return { view, viewName: VIEW_NAMES[view], mainRef, changeView, goToRecipes, resetView };
}
