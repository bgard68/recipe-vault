import { useCallback, useEffect, useRef, useState } from 'react';
import { startBackSteps } from '../utils/backSteps';
import { useBackStep } from './useBackStep';

export type AppView = 'recipes' | 'meal-plan' | 'shopping-list';

/** In the order of the view row. */
export const APP_VIEWS: readonly AppView[] = ['recipes', 'meal-plan', 'shopping-list'];

export const VIEW_NAMES: Record<AppView, string> = {
  recipes: 'Recipes',
  'meal-plan': 'Meal plan',
  'shopping-list': 'Shopping list',
};

/**
 * Which view is on screen. After the user changes it, focus goes to the main area, whose label is
 * the view's name, and the page to its top. Not on first load, nor when the view is reset.
 */
export function useAppView() {
  const [view, setView] = useState<AppView>('recipes');
  const mainRef = useRef<HTMLElement>(null);
  const changedByUser = useRef(false);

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

  return { view, viewName: VIEW_NAMES[view], mainRef, changeView, resetView };
}
