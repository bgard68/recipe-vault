import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Recipe, RecipeInput } from '../types/recipe';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useLeaveWarning } from '../hooks/useLeaveWarning';
import { useLinkErrors } from '../hooks/useLinkErrors';
import { usePasteRecipe, type ParsePastedRecipe } from '../hooks/usePasteRecipe';
import { usePhotoInput } from '../hooks/usePhotoInput';
import type { PhotoChange } from '../hooks/recipePhotoSave';
import { useRecipeFormState } from '../hooks/useRecipeFormState';
import { useRecipePhoto } from '../hooks/useRecipePhoto';
import { useShowPasteResult } from '../hooks/useShowPasteResult';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { buildRecipeInput } from '../utils/buildRecipeInput';
import { formSaveErrorMessage, reportError } from '../utils/errors';
import { parsePastedRecipe } from '../utils/parsePastedRecipe';
import type { shrinkPhoto } from '../utils/shrinkPhoto';
import { IngredientEditor } from './IngredientEditor';
import { PasteRecipe } from './PasteRecipe';
import { RecipeFormDetailsFields } from './RecipeFormDetailsFields';
import { RecipePhotoField } from './RecipePhotoField';
import { StepsEditor } from './StepsEditor';

const TITLE_MISSING = 'Please enter a recipe title.';

interface RecipeFormModalProps {
  initial?: Recipe | null;
  saving: boolean;
  onCancel: () => void;
  /** `photo` is what to do with the recipe's own picture; null when it is left as it is. */
  onSubmit: (input: RecipeInput, photo: PhotoChange | null) => Promise<void>;
  /** Reads a pasted recipe; tests pass a fake. */
  parsePasted?: ParsePastedRecipe;
  /** Makes a chosen picture ready to save; tests pass a fake. */
  shrink?: typeof shrinkPhoto;
}

/**
 * The add/edit recipe dialog. It owns the dialog (focus, Escape, backdrop, closing with unsaved
 * changes) and the save (title check, error message; the links are checked in useLinkErrors); the
 * field values live in useRecipeFormState and the inputs in RecipeFormDetailsFields,
 * IngredientEditor and StepsEditor. The photo is apart, in useRecipePhoto and RecipePhotoField, as it is
 * saved apart from the recipe.
 * A new recipe can also be filled in from pasted text (PasteRecipe).
 */
export function RecipeFormModal({
  initial,
  saving,
  onCancel,
  onSubmit,
  parsePasted = parsePastedRecipe,
  shrink,
}: RecipeFormModalProps) {
  const {
    details,
    setField,
    ingredients,
    setIngredients,
    quickPaste,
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
  // Not once there is a title: it is about something that is over.
  const shownError = error?.message === TITLE_MISSING && details.title.trim() ? null : error;
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const panelRef = useRef<HTMLFormElement>(null);
  const { linkErrors, checkLinks, clearLinkError, clearLinkErrors } = useLinkErrors(panelRef);
  const { scrollRef, showPasteResult } = useShowPasteResult(panelRef);
  const pasteRecipe = usePasteRecipe({
    parse: parsePasted,
    overwrittenBy,
    notFrom,
    onFill: (draft) => {
      fillFields(draft);
      setError(null);
      clearLinkErrors();
      showPasteResult();
    },
  });

  const photo = useRecipePhoto(initial, shrink);
  const photoInput = usePhotoInput(photo, saving);

  // Text still in a paste box is not in `fields` yet, but would be lost all the same. So would a photo.
  const fieldsChanged = useUnsavedChanges(fields);
  const photoChanged = photo.change !== null || photo.preparing;
  const dirty = fieldsChanged || photoChanged || quickPaste.hasText || pasteRecipe.hasText;
  useLeaveWarning(dirty);

  // Every way out of the form goes through here. While a save is in flight the form stays
  // open, so a failed save can still show its error and a late success cannot close a form
  // opened after it. Changes are only thrown away after the user confirms. Returns whether it closed.
  const requestClose = useCallback(() => {
    if (saving) return false;
    if (dirty && !window.confirm('Discard your changes to this recipe?')) return false;
    onCancel();
    return true;
  }, [saving, dirty, onCancel]);

  const backdrop = useBackdropClose(requestClose);
  useBackStep(requestClose);

  useDialogFocus(panelRef);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [requestClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    // The button is disabled then, but the recipe would be saved without the photo.
    if (photo.preparing) return;
    if (!details.title.trim()) {
      setError({ message: TITLE_MISSING });
      return;
    }
    setError(null);
    if (!checkLinks(details, initial)) return;

    try {
      // Lines left in the quick-paste box are saved too. They become rows first, so that a second
      // try after a failed save sends the same recipe, ingredient ids included.
      await onSubmit(buildRecipeInput({ ...fields, ingredients: quickPaste.append() }), photo.change);
    } catch (err) {
      reportError('Save recipe', err);
      photo.noteFailedSave(err);
      // A new recipe still being saved (409) keeps the form open and asks for its button to be
      // pressed again, which resends the same key, so it cannot save twice.
      setError({ message: formSaveErrorMessage(err, !initial) });
    }
  };

  const saveLabel = initial ? 'Save Changes' : 'Create Recipe';
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="form-modal-title"
      {...backdrop}
    >
      <form
        ref={panelRef}
        className="modal-panel modal-large"
        tabIndex={-1}
        onSubmit={(e) => void handleSubmit(e)}
        onPaste={photoInput.onPaste}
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
          {shownError && (
            <div ref={errorRef} className="form-error" role="alert">
              {shownError.message}
            </div>
          )}

          {!initial && <PasteRecipe box={pasteRecipe} />}

          <RecipeFormDetailsFields
            details={details}
            setField={setField}
            linkErrors={linkErrors}
            clearLinkError={clearLinkError}
            hasOwnPhoto={photo.hasPhoto}
            photoField={
              <RecipePhotoField photo={photo} input={photoInput} saveLabel={saveLabel} disabled={saving} />
            }
          />

          <IngredientEditor
            ingredients={ingredients}
            setIngredients={setIngredients}
            quickPaste={quickPaste}
          />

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
          <button type="submit" className="btn btn-primary" disabled={saving || photo.preparing}>
            {saving ? 'Saving...' : saveLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
