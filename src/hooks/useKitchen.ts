import { useCallback, useEffect, useRef, useState } from 'react';
import type { MealPlan, ShoppingList } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { makeId } from '../utils/format';
import { addedMessage, hasIngredients, LIST_NOT_LOADED_MESSAGE, type AddedCount } from '../utils/kitchenMessages';
import type { ShoppingAddition } from '../utils/mealPlan';
import { addRecipesToList } from '../utils/shoppingList';
import type { AppView } from './useAppView';
import { EXPIRED_WHILE_EDITING_MESSAGE, useExpiryWhileEditing } from './useExpiryWhileEditing';
import { useMealPlan } from './useMealPlan';
import { useShoppingList } from './useShoppingList';
import { useSignOutWhenSaved } from './useSignOutWhenSaved';
import type { DocumentSession, OwnedDocument } from './useUserDocument';

interface UseKitchenOptions {
  auth: DocumentSession & { isDemo: boolean };
  view: AppView;
  /** Null while they are loading or failed to load: a recipe not among them may then still exist. */
  recipes: Recipe[] | null;
  /** The recipe form is on screen: what is typed in it must outlive a 401 on a document. */
  formOpen: boolean;
  notify: (message: string) => void;
}

/** A dialog opened from the recipe window, over it. */
export type KitchenDialog = { kind: 'plan'; recipe: Recipe; servings: number } | { kind: 'share'; recipe: Recipe };

/** An addition the user has not been told about, because the list was not loaded yet. */
interface Unreported {
  /** The recipe whose window it came from; none for a week of the meal plan. */
  recipeId?: string;
  /** Read each time the change is applied, so that it can still be replaced while it waits. */
  additions: ShoppingAddition[];
  count: () => AddedCount;
}

/** Shows a document's problem as a toast when nothing on screen shows it already. */
function useProblemToast(problem: string | null, shownElsewhere: boolean, toast: () => void) {
  useEffect(() => {
    if (problem !== null && !shownElsewhere) toast();
    // Only a new problem is told: not the same one again on a change of view or an automatic retry.
  }, [problem]);
}

/**
 * The meal plan, the shopping list and what the recipe window does with them. Each document is
 * loaded when its view or dialog opens, or something is added to it, and not before.
 */
export function useKitchen({ auth, view, recipes, formOpen, notify }: UseKitchenOptions) {
  const [dialog, setDialog] = useState<KitchenDialog | null>(null);
  const [unreported, setUnreported] = useState<Unreported[]>([]);
  const planShown = view === 'meal-plan' || dialog?.kind === 'plan';
  const listShown = view === 'shopping-list';
  // A 401 on one document must not end the session while the other one has an unsaved change, nor
  // while the recipe form is open.
  const unsaved = useRef(false);
  const unlessUnsaved = (expire: () => void) => () => {
    if (!unsaved.current) expire();
  };
  const expiry = useExpiryWhileEditing({
    auth: { ...auth, expireSession: unlessUnsaved(auth.expireSession) },
    formOpen,
  });
  // Asked here too: with a change unsaved the 401 is not held at all, because once that change is
  // saved the sign-in is known to work, and closing the form must not end the session then.
  const documentAuth = { ...auth, expireSession: unlessUnsaved(expiry.expireSession) };
  const plan = useMealPlan(documentAuth, planShown);
  const list = useShoppingList(documentAuth, listShown);
  useEffect(() => {
    unsaved.current = plan.saving || list.saving;
  });

  // The plan dialog shows a load that failed, but not a save.
  const planProblemShown = view === 'meal-plan' || (planShown && plan.status === 'failed');
  // Nor the second document that the same expiry stopped: its message would replace the one below.
  useProblemToast(plan.problem, planProblemShown || expiry.isHeld, () => notify(plan.problem ?? ''));
  useProblemToast(list.problem, listShown || expiry.isHeld, () =>
    notify(list.status === 'failed' ? LIST_NOT_LOADED_MESSAGE : (list.problem ?? ''))
  );
  // After the two above, so that these messages are the ones that stay when several have something
  // to say.
  useEffect(() => {
    if (expiry.isHeld) notify(EXPIRED_WHILE_EDITING_MESSAGE);
  }, [expiry.isHeld, notify]);
  const { signOutWhenSaved, noteChange } = useSignOutWhenSaved({ auth, mealPlan: plan, shoppingList: list, notify });

  const mealPlan: OwnedDocument<MealPlan> = {
    ...plan,
    update: (change) => {
      noteChange();
      plan.update(change);
    },
  };
  const shoppingList: OwnedDocument<ShoppingList> = {
    ...list,
    update: (change) => {
      noteChange();
      list.update(change);
    },
    clear: () => {
      // Or the emptied list would count as loaded, and the additions as made.
      setUnreported([]);
      list.clear();
    },
  };

  // How many ingredients fitted is known only once the additions were applied to the stored list.
  useEffect(() => {
    if (unreported.length === 0 || list.status !== 'ready') return;
    if (list.incomplete) {
      // None of them will be stored, so they are not said to be added.
      notify(list.problem ?? '');
      setUnreported([]);
      return;
    }
    const counts = unreported.map(({ count }) => count());
    notify(
      addedMessage(
        unreported.flatMap(({ additions }) => additions),
        {
          added: counts.reduce((sum, c) => sum + c.added, 0),
          leftOut: counts.reduce((sum, c) => sum + c.leftOut, 0),
        }
      )
    );
    setUnreported([]);
  }, [unreported, list.status, notify]);

  /**
   * Safe before the list has loaded: the change waits in the document, which loads the stored
   * list first and then applies it to that.
   */
  const addToShoppingList = (additions: ShoppingAddition[], recipeId?: string) => {
    if (!hasIngredients(additions)) {
      notify(addedMessage(additions, { added: 0, leftOut: 0 }));
      return;
    }
    // Pressed again in the recipe's window after "could not be loaded": the first addition is still
    // waiting, and a second one would double the amounts. The servings may have changed since.
    const waiting = unreported.find((earlier) => recipeId !== undefined && earlier.recipeId === recipeId);
    if (list.status === 'failed' && waiting) {
      waiting.additions = additions;
      noteChange();
      list.reload();
      return;
    }
    const additionId = makeId('add');
    let latest: AddedCount = { added: 0, leftOut: 0 };
    const addition: Unreported = { recipeId, additions, count: () => latest };
    shoppingList.update((current) => {
      const { list: next, added, leftOut } = addRecipesToList(current, addition.additions, additionId);
      // Nothing is counted on a list that already holds this addition; the first count stands.
      if (added + leftOut > 0) latest = { added, leftOut };
      return next;
    });
    // Forgets the last failure, so that the next one is told even when it is the same.
    if (list.status === 'failed') list.reload();
    setUnreported((earlier) => [...earlier, addition]);
  };

  const closeDialog = useCallback(() => setDialog(null), []);

  // Its recipe was deleted: the delete was still under way when the dialog was opened.
  useEffect(() => {
    if (dialog && recipes && !recipes.some(({ id }) => id === dialog.recipe.id)) setDialog(null);
  }, [dialog, recipes]);

  return {
    /** Each with `saving`, `clear` and what else deleteWithDocuments needs. */
    mealPlan,
    shoppingList,
    dialog,
    closeDialog,
    openPlan: (recipe: Recipe, servings: number) => setDialog({ kind: 'plan', recipe, servings }),
    openShare: (recipe: Recipe) => setDialog({ kind: 'share', recipe }),
    /** For the meal plan, which asks before a week is added again. */
    addToShoppingList: (additions: ShoppingAddition[]) => addToShoppingList(additions),
    addRecipe: (recipe: Recipe, servings: number) =>
      // A recipe with no servings cannot be scaled; its amounts are used as they are.
      addToShoppingList([{ recipe, factor: recipe.servings > 0 ? servings / recipe.servings : 1 }], recipe.id),
    /** An addition is waiting for the list to load. */
    listLoading: unreported.length > 0 && list.status === 'loading',
    signOutWhenSaved,
    /** Call when the recipe form was saved: the sign-in works, so the session need not end. */
    forgetExpiry: expiry.forgetExpiry,
    /** For the end of a session. The documents empty themselves. */
    reset: () => {
      setDialog(null);
      setUnreported([]);
      expiry.forgetExpiry();
    },
  };
}
