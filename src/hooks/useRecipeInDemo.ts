import { useEffect, useRef } from 'react';
import type { ActionOffer } from '../types/actionOffer';
import type { Recipe } from '../types/recipe';
import { deleteNoteInDemo } from '../utils/deletedMessages';
import { ANOTHER_RUNS, SAVED_AND_UPDATED, SAVED_NOT_IN_DEMO, savedNotUpdatedText } from '../utils/demoActionText';
import type { ActionBarState } from './useActionBar';
import type { ManageDemo } from './useManageDemo';

/** What the site's owner can do with a recipe in its window. */
export interface DemoSwitchAction {
  inDemo: boolean;
  /** It is not known yet whether it is in the demo. */
  disabled: boolean;
  onPress: () => void;
}

interface UseRecipeInDemoOptions {
  manageDemo: Pick<ManageDemo, 'canPublish' | 'demo'>;
  bar: Pick<ActionBarState, 'offer' | 'show' | 'clear'>;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
}

/**
 * The demo, for one recipe outside the page "Manage demo": in its window, before it is deleted, and after it
 * was saved in the form. Only for the site's owner; for anybody else nothing of it is there.
 */
export function useRecipeInDemo(options: UseRecipeInDemoOptions) {
  const { manageDemo, notify } = options;
  const { canPublish, demo } = manageDemo;
  const placeOf = (recipeId: string) => (canPublish ? demo.placeOf(recipeId) : null);

  // A save, and "Try again" long after it, end in a later render than the one they were pressed in.
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  /** The bar that says that this recipe's update failed. */
  const failed = useRef<{ recipeId: string; offer: ActionOffer } | null>(null);

  /** Gives what the bar is to say, or null when there is nothing to do any more. Never rejects. */
  const send = async (recipeId: string, saved?: Recipe): Promise<ActionOffer | null> => {
    const isCurrent = latest.current.captureSession();
    const result = await latest.current.manageDemo.demo.tryUpdate(recipeId, saved);
    // The next person must not read about it.
    if (!isCurrent()) return null;
    let text: string;
    switch (result.outcome) {
      case 'asked':
        return null;
      case 'done':
        latest.current.notify(SAVED_AND_UPDATED);
        return null;
      case 'notPublic':
        latest.current.notify(SAVED_NOT_IN_DEMO);
        return null;
      case 'dropped':
        text = savedNotUpdatedText(ANOTHER_RUNS);
        break;
      case 'failed':
        text = savedNotUpdatedText(result.reason, result.isUnclear);
        break;
    }
    const offer: ActionOffer = {
      text,
      action: 'Try again',
      running: 'Updating the demo…',
      lasts: null,
      failed: true,
      // From useRecipeSave.
      replaces: 'Recipe updated',
      // The recipe as it is by then, which can have been edited again.
      run: () => send(recipeId),
    };
    failed.current = { recipeId, offer };
    return offer;
  };

  const updateAfterSave = async (saved: Recipe) => {
    const { bar } = latest.current;
    // Said of the save before this one.
    if (failed.current?.recipeId === saved.id && bar.offer === failed.current.offer) bar.clear();
    const offer = await send(saved.id, saved);
    if (offer) latest.current.bar.show(offer);
  };

  return {
    /** For the recipe's window; undefined for anybody but the owner. */
    switchFor: (recipe: Recipe): DemoSwitchAction | undefined => {
      if (!canPublish) return undefined;
      const place = placeOf(recipe.id);
      return {
        inDemo: place?.inDemo === true,
        disabled: place === null,
        onPress: () => {
          if (!place || demo.working === recipe.id) return;
          if (demo.busy) {
            notify(ANOTHER_RUNS);
            return;
          }
          const target = { recipe, builtInId: place.builtInId };
          void (place.inDemo ? demo.turnOff(target) : demo.turnOn(target));
        },
      };
    },
    isInDemo: (recipe: Recipe | null): boolean => recipe !== null && placeOf(recipe.id)?.inDemo === true,
    deleteNote: (note: string, recipe: Recipe): string => deleteNoteInDemo(note, placeOf(recipe.id)),
    updateAfterSave: (saved: Recipe) => void updateAfterSave(saved),
  };
}
