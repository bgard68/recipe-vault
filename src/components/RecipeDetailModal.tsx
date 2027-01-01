import { useRef } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogEscape } from '../hooks/useDialogEscape';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useChosenServings } from '../hooks/useCookingMemory';
import type { DemoSwitchAction } from '../hooks/useRecipeInDemo';
import { useScreenOn } from '../hooks/useScreenOn';
import type { Recipe } from '../types/recipe';
import type { CookingMemory } from '../utils/cookingMemory';
import { deviceSender } from '../utils/deviceShare';
import { recipeMessage } from '../utils/messageText';
import { DirectionsList } from './DirectionsList';
import { IngredientChecklist } from './IngredientChecklist';
import { RecipeDetailFooter } from './RecipeDetailFooter';
import { RecipeDetailHeader } from './RecipeDetailHeader';
import { RecipeDetailIntro } from './RecipeDetailIntro';

interface RecipeDetailModalProps {
  recipe: Recipe;
  /**
   * A favorite or rating change of this recipe is being saved. Edit waits for it: a form opened
   * now would start from the version that change replaces, and conflict with it when saved.
   */
  editDisabled?: boolean;
  onClose: () => void;
  onEdit: (recipe: Recipe) => void;
  onDuplicate: (recipe: Recipe) => void;
  /** Resolves once the delete has finished, successfully or not (the caller reports errors). */
  onDelete: (recipe: Recipe) => Promise<void>;
  /** See RecipeDetailFooter. */
  deleteNote: string;
  onToggleFavorite: (recipe: Recipe) => void;
  onRate: (recipe: Recipe, rating: number) => void;
  /** Left out where a recipe cannot be shared. */
  onShare?: (recipe: Recipe) => void;
  /** Only for the site's owner. */
  demo?: DemoSwitchAction;
  /** Both get the servings chosen here, not the recipe's own. */
  onAddToShoppingList?: (recipe: Recipe, servings: number) => void;
  onPlan?: (recipe: Recipe, servings: number) => void;
  /** Closes this window and shows the recipes with the tag. Without it the tags are plain text. */
  onShowTag?: (tag: string) => void;
  /** The shopping list is still loading. */
  addToListDisabled?: boolean;
  /** Keeps the ticks and the chosen servings when the window is closed; without it they go with it. */
  cookingMemory?: CookingMemory;
  notify: (message: string) => void;
}

/**
 * The recipe view dialog. It owns the dialog itself (focus, Escape, backdrop click) and the
 * chosen servings, which both the servings scaler and the ingredient amounts use; each section
 * has its own ticks and confirmations.
 */
export function RecipeDetailModal({
  recipe,
  editDisabled = false,
  onClose,
  onEdit,
  onDuplicate,
  onDelete,
  deleteNote,
  onToggleFavorite,
  onRate,
  onShare,
  demo,
  onAddToShoppingList,
  onPlan,
  onShowTag,
  addToListDisabled,
  cookingMemory,
  notify,
}: RecipeDetailModalProps) {
  const [servings, setServings] = useChosenServings(recipe, cookingMemory);
  useScreenOn();
  const send = deviceSender(notify);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(onClose);

  const deleting = useRef(false);
  const handleDelete = async (toDelete: Recipe) => {
    deleting.current = true;
    try {
      await onDelete(toDelete);
    } finally {
      deleting.current = false;
    }
  };
  useBackStep(() => {
    if (deleting.current) return false;
    onClose();
  });

  useDialogEscape(panelRef, onClose);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-modal-title"
      {...backdrop}
    >
      <div className="modal-panel modal-large printable-recipe" ref={panelRef} tabIndex={-1}>
        <RecipeDetailHeader
          recipe={recipe}
          editDisabled={editDisabled}
          onClose={onClose}
          onEdit={onEdit}
          onDuplicate={onDuplicate}
          onToggleFavorite={onToggleFavorite}
          onShare={onShare}
          demo={demo}
          onSend={send && (() => send({ text: recipeMessage(recipe, servings) }))}
        />

        <div className="detail-scroll">
          <RecipeDetailIntro
            recipe={recipe}
            servings={servings}
            setServings={setServings}
            onRate={onRate}
            onAddToShoppingList={onAddToShoppingList && (() => onAddToShoppingList(recipe, servings))}
            addToListDisabled={addToListDisabled}
            onPlan={onPlan && (() => onPlan(recipe, servings))}
            onShowTag={onShowTag}
          />

          <div className="detail-columns">
            <IngredientChecklist
              recipeId={recipe.id}
              ingredients={recipe.ingredients}
              recipeServings={recipe.servings}
              servings={servings}
              onResetServings={() => setServings(recipe.servings)}
              cookingMemory={cookingMemory}
            />
            <DirectionsList
              recipeId={recipe.id}
              recipeServings={recipe.servings}
              servings={servings}
              steps={recipe.steps}
              notes={recipe.notes}
              cookingMemory={cookingMemory}
            />
          </div>
        </div>

        <RecipeDetailFooter
          recipe={recipe}
          editDisabled={editDisabled}
          onEdit={onEdit}
          onDelete={handleDelete}
          deleteNote={deleteNote}
        />
      </div>
    </div>
  );
}
