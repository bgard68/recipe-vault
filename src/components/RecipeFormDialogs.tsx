import type { useRecipeMutations } from '../hooks/useRecipeMutations';
import type { Recipe } from '../types/recipe';
import { RecipeFormModal } from './RecipeFormModal';
import { SaveConflictDialog } from './SaveConflictDialog';

interface RecipeFormDialogsProps {
  open: boolean;
  /** The recipe being edited; null for a new one. */
  recipe: Recipe | null;
  knownTags: readonly string[];
  mutations: Pick<
    ReturnType<typeof useRecipeMutations>,
    'saving' | 'handleSave' | 'conflict' | 'resolving' | 'loadTheirVersion' | 'keepMyChanges' | 'dismissConflict'
  >;
  onCancel: () => void;
  /**
   * Closes the form once its recipe is saved. When something was typed during the save, it is given the saved
   * recipe instead, and the form stays open with that.
   */
  onSaved: (continueWith?: Recipe) => void;
  /** The demo shows the recipe; false also while that is not known. */
  inDemo?: boolean;
  /** Updates the demo with the recipe, which is saved. Never called for a save that did not work. */
  onUpdateDemo?: (saved: Recipe) => void;
}

/** Writing a recipe: the form, and over it the question whose version to keep when a save is refused. */
export function RecipeFormDialogs(props: RecipeFormDialogsProps) {
  const { open, recipe, knownTags, mutations, onCancel, onSaved, inDemo, onUpdateDemo } = props;
  /** Without a saved recipe (their version was loaded, or it was deleted elsewhere) the form always closes. */
  const closeUnlessNewer = (saved: Recipe | undefined, staysOpen: () => boolean): boolean => {
    const stays = saved !== undefined && staysOpen();
    onSaved(stays ? saved : undefined);
    return !stays;
  };
  return (
    <>
      {open && (
        <RecipeFormModal
          initial={recipe}
          knownTags={knownTags}
          saving={mutations.saving}
          onCancel={onCancel}
          inDemo={inDemo}
          onSubmit={(input, photo, updateDemo, staysOpen) => {
            const closeForm = (saved?: Recipe) => closeUnlessNewer(saved, staysOpen);
            return mutations.handleSave(input, recipe, closeForm, photo, updateDemo ? onUpdateDemo : undefined);
          }}
        />
      )}

      {mutations.conflict && (
        <SaveConflictDialog
          recipeTitle={mutations.conflict.recipe.title}
          busy={mutations.resolving}
          onLoadTheirs={() => void mutations.loadTheirVersion()}
          onKeepMine={() => void mutations.keepMyChanges()}
          onDismiss={mutations.dismissConflict}
        />
      )}
    </>
  );
}
