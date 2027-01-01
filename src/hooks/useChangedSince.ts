import { useEffect, useRef } from 'react';
import type { RecipeChanges } from '../utils/recipeChanges';

/**
 * Which recipes this tab is changing or has changed since `start`. The list alone does not tell: it has a
 * photo of the owner's only once the API has answered, and until then another upload could go over it.
 */
export function useChangedSince(changes: () => RecipeChanges) {
  const watch = useRef<ReturnType<RecipeChanges['watch']> | null>(null);
  useEffect(
    () => () => {
      watch.current?.stop();
      watch.current = null;
    },
    []
  );
  return {
    start: () => {
      watch.current?.stop();
      watch.current = changes().watch();
    },
    has: (recipeId: string): boolean => watch.current?.ids.has(recipeId) ?? false,
  };
}
