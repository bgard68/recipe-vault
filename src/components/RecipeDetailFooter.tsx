import { Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Recipe } from '../types/recipe';

interface RecipeDetailFooterProps {
  recipe: Recipe;
  /** See RecipeDetailModal. */
  editDisabled?: boolean;
  onEdit: (recipe: Recipe) => void;
  /** Resolves once the delete has finished, successfully or not (the caller reports errors). */
  onDelete: (recipe: Recipe) => Promise<void>;
}

/** The recipe view's bottom bar: Delete (asks to confirm first) and Edit. */
export function RecipeDetailFooter({ recipe, editDisabled = false, onEdit, onDelete }: RecipeDetailFooterProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Another recipe, or this one edited, starts without a pending "Delete?" question.
  useEffect(() => {
    setConfirmDelete(false);
  }, [recipe.id, recipe.servings]);

  // One delete at a time, so a second click cannot send a second delete for a recipe that is
  // already gone. The ref blocks a second click at once, even one that arrives before React
  // re-renders; the state disables Confirm and Cancel for as long as the request runs.
  const deleteInFlight = useRef(false);
  const handleConfirmDelete = async () => {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    try {
      await onDelete(recipe);
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  };

  return (
    <div className="modal-footer no-print">
      {confirmDelete ? (
        <div className="confirm-delete">
          <span>Delete &ldquo;{recipe.title}&rdquo;?</span>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void handleConfirmDelete()}
            disabled={deleting}
          >
            {deleting ? 'Deleting...' : 'Confirm Delete'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setConfirmDelete(false)}
            disabled={deleting}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-danger-outline"
          onClick={() => setConfirmDelete(true)}
        >
          <Trash2 size={16} />
          Delete Recipe
        </button>
      )}

      <button type="button" className="btn btn-primary" onClick={() => onEdit(recipe)} disabled={editDisabled}>
        <Pencil size={16} />
        Edit Recipe
      </button>
    </div>
  );
}
