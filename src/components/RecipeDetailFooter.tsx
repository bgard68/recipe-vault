import { Pencil, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { Recipe } from '../types/recipe';

interface RecipeDetailFooterProps {
  recipe: Recipe;
  /** See RecipeDetailModal. */
  editDisabled?: boolean;
  onEdit: (recipe: Recipe) => void;
  /** Resolves once the delete has finished, successfully or not (the caller reports errors). */
  onDelete: (recipe: Recipe) => Promise<void>;
  /** Under the question: whether and how the recipe can be put back. */
  deleteNote: string;
}

/** The recipe view's bottom bar: Delete and Edit, or, after Delete, the question whether to. */
export function RecipeDetailFooter({
  recipe,
  editDisabled = false,
  onEdit,
  onDelete,
  deleteNote,
}: RecipeDetailFooterProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Another recipe, or this one edited, starts without a pending "Delete?" question.
  useEffect(() => {
    setConfirmDelete(false);
  }, [recipe.id, recipe.servings]);

  // Each press removes the button that had focus. The question gets it, not Confirm Delete, which a
  // held Enter key would press; after the question, the Delete button has it again.
  const questionId = useId();
  const warningId = useId();
  const questionRef = useRef<HTMLDivElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (confirmDelete) questionRef.current?.focus();
    else if (wasAsking.current) deleteRef.current?.focus();
    wasAsking.current = confirmDelete;
  }, [confirmDelete]);

  // One delete at a time, so a second click cannot send a second delete for a recipe that is
  // already gone. The ref blocks a second click at once, even one that arrives before React
  // re-renders; the state disables Confirm and Cancel for as long as the request runs.
  const deleteInFlight = useRef(false);
  const handleConfirmDelete = async () => {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    // A browser takes focus from a button that gets disabled, and a delete that fails leaves the
    // question open: focus waits on the question, one Tab before Confirm Delete.
    questionRef.current?.focus();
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
        <div
          ref={questionRef}
          className="confirm-delete"
          role="group"
          aria-labelledby={questionId}
          aria-describedby={warningId}
          tabIndex={-1}
        >
          <div className="confirm-delete-text">
            <span id={questionId} className="confirm-delete-question">
              Delete &ldquo;{recipe.title}&rdquo;?
            </span>
            <span id={warningId}>{deleteNote}</span>
          </div>
          <div className="confirm-delete-actions">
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
        </div>
      ) : (
        <>
          <button
            ref={deleteRef}
            type="button"
            className="btn btn-danger-outline"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 size={16} />
            Delete Recipe
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onEdit(recipe)} disabled={editDisabled}>
            <Pencil size={16} />
            Edit Recipe
          </button>
        </>
      )}
    </div>
  );
}
