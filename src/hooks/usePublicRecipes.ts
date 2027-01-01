import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { showStoredCopies, type FollowScope } from '../api/publicCopies';
import {
  getPublicRecipes,
  loadPublicRecipesOnce,
  publicRecipesReadAt,
  subscribeToPublicRecipes,
} from '../api/publicRecipesStore';
import { localFollowPublicRecipes } from '../api/recipesLocal';
import type { PublicRecipe } from '../types/publicRecipe';
import type { AuthSessionState, Recipe } from '../types/recipe';
import { isPublicRecipeId } from '../utils/publicRecipeId';

interface UsePublicRecipesOptions {
  session: AuthSessionState | null;
  isDemo: boolean;
  recipes: readonly Recipe[];
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  captureSession: () => () => boolean;
  /**
   * The recipe whose window or form is open. A copy of a public recipe is not changed or taken away
   * under it, or a visitor could not save what they typed; it follows once this is another or none.
   */
  openRecipeId?: string;
}

/**
 * Brings the owner's public recipes into the demo's list, and reads them for an account that was given
 * one, whose photo is public and not the account's own (usePhoto). Nothing waits for them, and without an
 * answer everything stays as it is.
 */
export function usePublicRecipes({
  session,
  isDemo,
  recipes,
  setRecipes,
  captureSession,
  openRecipeId,
}: UsePublicRecipesOptions): void {
  const hasApi = session !== null && session.storage !== 'browser-local';
  const wanted = isDemo || (hasApi && recipes.some(({ id }) => isPublicRecipeId(id)));
  useEffect(() => {
    // Reports its own errors and never rejects.
    if (wanted) void loadPublicRecipesOnce();
  }, [wanted]);

  // Not into an empty list: it is still loading, and would then replace what is shown here, or its user
  // deleted everything.
  const canFollow = isDemo && recipes.length > 0;
  const heldId = isPublicRecipeId(openRecipeId) ? openRecipeId : undefined;
  /** The list that was applied last, and the copy that was open then and has yet to follow it. */
  const applied = useRef<{ list: readonly PublicRecipe[]; waitingId?: string } | null>(null);
  useEffect(() => {
    if (!canFollow) return;
    const isCurrent = captureSession();
    const follow = () => {
      const list = getPublicRecipes();
      if (!list || !isCurrent()) return;
      // Each list once: by the next time a copy is opened or closed it can be hours old.
      let scope: FollowScope = { heldId };
      if (applied.current?.list === list) {
        const { waitingId } = applied.current;
        if (waitingId === undefined || waitingId === heldId) return;
        scope = { onlyId: waitingId };
        applied.current = { list };
      } else {
        applied.current = { list, waitingId: heldId };
      }
      const stored = localFollowPublicRecipes(list, publicRecipesReadAt(), scope);
      if (stored) setRecipes((shown) => showStoredCopies(shown, stored));
    };
    follow();
    return subscribeToPublicRecipes(follow);
  }, [canFollow, heldId, captureSession, setRecipes]);
}
