import type { useKitchen } from '../hooks/useKitchen';
import { PlanRecipeDialog } from './PlanRecipeDialog';
import { ShareRecipeDialog } from './ShareRecipeDialog';

interface KitchenDialogsProps {
  kitchen: Pick<ReturnType<typeof useKitchen>, 'dialog' | 'closeDialog' | 'mealPlan'>;
  notify: (message: string) => void;
}

/**
 * The dialog opened from the recipe window, if any: see KitchenDialog. Rendered beside that window,
 * not in it: a click on its backdrop must not close both.
 */
export function KitchenDialogs({ kitchen, notify }: KitchenDialogsProps) {
  const { dialog, closeDialog, mealPlan } = kitchen;
  if (dialog === null) return null;
  if (dialog.kind === 'share') return <ShareRecipeDialog recipe={dialog.recipe} onClose={closeDialog} />;
  return (
    <PlanRecipeDialog
      recipe={dialog.recipe}
      servings={dialog.servings}
      plan={mealPlan}
      onClose={closeDialog}
      notify={notify}
    />
  );
}
