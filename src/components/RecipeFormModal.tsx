import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Recipe, RecipeInput } from '../types/recipe';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { ParsePastedRecipe } from '../hooks/usePasteRecipe';
import { useRecipeFormState } from '../hooks/useRecipeFormState';
import { useShowPasteResult } from '../hooks/useShowPasteResult';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { buildRecipeInput } from '../utils/buildRecipeInput';
import { formSaveErrorMessage, reportError } from '../utils/errors';
import { httpLinkError } from '../utils/format';
import { parsePastedRecipe } from '../utils/parsePastedRecipe';
import type { DraftFields } from '../utils/pastedDraft';
import { IngredientEditor } from './IngredientEditor';
import { PasteRecipe } from './PasteRecipe';
import { RecipeFormDetailsFields } from './RecipeFormDetailsFields';
import { StepsEditor } from './StepsEditor';

interface RecipeFormModalProps {
  initial?: Recipe | null;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (input: RecipeInput) => Promise<void>;
  /** Reads a pasted recipe; tests pass a fake. */
  parsePasted?: ParsePastedRecipe;
}

/**
 * The add/edit recipe dialog. It owns the dialog (focus, Escape, backdrop, closing with unsaved
 * changes) and the save (title and link checks, error message); the field values live in
 * useRecipeFormState and the inputs in RecipeFormDetailsFields, IngredientEditor and StepsEditor.
 * A new recipe can also be filled in from pasted text (PasteRecipe).
 */
export function RecipeFormModal({
  initial,
  saving,
  onCancel,
  onSubmit,
  parsePasted = parsePastedRecipe,
}: RecipeFormModalProps) {
  const {
    details,
    setField,
    ingredients,
    setIngredients,
    steps,
    setSteps,
    fields,
    overwrittenBy,
    notFrom,
    fillFields,
  } = useRecipeFormState(initial);
  // An object, not a string, so that failing again with the same message is a new error and
  // scrolls into view again. The error is at the top of the scrolling fields and Save is in the
  // fixed footer, so without this a failed Save on a scrolled form looks like nothing happened.
  const [error, setError] = useState<{ message: string } | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  // Every way out of the form goes through here. While a save is in flight the form stays
  // open, so a failed save can still show its error and a late success cannot close a form
  // opened after it. Changes are only thrown away after the user confirms.
  const dirty = useUnsavedChanges(fields);
  const requestClose = useCallback(() => {
    if (saving) return;
    if (dirty && !window.confirm('Discard your changes to this recipe?')) return;
    onCancel();
  }, [saving, dirty, onCancel]);

  // A click only closes the form when it both starts and ends on the backdrop: dragging a text
  // selection out of a field and releasing over the backdrop is not a request to close.
  const pressStartedOnBackdrop = useRef(false);

  const panelRef = useRef<HTMLFormElement>(null);
  useDialogFocus(panelRef);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [requestClose]);

  const { scrollRef, showPasteResult } = useShowPasteResult(panelRef);
  const handlePasteFill = (draft: DraftFields) => {
    fillFields(draft);
    setError(null);
    showPasteResult();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!details.title.trim()) {
      setError({ message: 'Please enter a recipe title.' });
      return;
    }
    const linkError =
      httpLinkError('Photo URL', details.imageUrl, initial?.imageUrl) ??
      httpLinkError('Source URL', details.sourceUrl, initial?.sourceUrl);
    if (linkError) {
      setError({ message: linkError });
      return;
    }
    setError(null);

    try {
      await onSubmit(buildRecipeInput(fields));
    } catch (err) {
      reportError('Save recipe', err);
      // A new recipe still being saved (409) keeps the form open with a "press Save again"
      // message; Save then resends the same key, so it cannot save twice.
      setError({ message: formSaveErrorMessage(err, !initial) });
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="form-modal-title"
      onMouseDown={(e) => {
        pressStartedOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressStartedOnBackdrop.current && e.target === e.currentTarget) requestClose();
      }}
    >
      <form
        ref={panelRef}
        className="modal-panel modal-large"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="modal-header">
          <h2 id="form-modal-title" className="modal-heading">
            {initial ? 'Edit Recipe' : 'Add New Recipe'}
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={requestClose}
            aria-label="Close form"
          >
            <X size={20} />
          </button>
        </div>

        <div ref={scrollRef} className="form-scroll">
          {error && (
            <div ref={errorRef} className="form-error" role="alert">
              {error.message}
            </div>
          )}

          {!initial && (
            <PasteRecipe
              parse={parsePasted}
              overwrittenBy={overwrittenBy}
              notFrom={notFrom}
              onFill={handlePasteFill}
            />
          )}

          <RecipeFormDetailsFields details={details} setField={setField} />

          <IngredientEditor ingredients={ingredients} setIngredients={setIngredients} />

          <StepsEditor steps={steps} setSteps={setSteps} />

          <label className="field span-2">
            <span>Chef&apos;s Notes</span>
            <textarea
              name="notes"
              rows={3}
              value={details.notes}
              onChange={(e) => setField('notes', e.target.value)}
              placeholder="Substitutions, storage tips, or serving suggestions..."
            />
          </label>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={requestClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving...' : initial ? 'Save Changes' : 'Create Recipe'}
          </button>
        </div>
      </form>
    </div>
  );
}
