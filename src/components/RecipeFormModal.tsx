import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Recipe, RecipeInput } from '../types/recipe';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogEscape } from '../hooks/useDialogEscape';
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
import { RecipeFormFooter } from './RecipeFormFooter';
import { RecipeFormNewerNote } from './RecipeFormNewerNote';
import { RecipePhotoField } from './RecipePhotoField';
import { StepsEditor } from './StepsEditor';

const TITLE_MISSING = 'Please enter a recipe title.';

interface RecipeFormModalProps {
  initial?: Recipe | null;
  saving: boolean;
  onCancel: () => void;
  /**
   * `photo` is what to do with the recipe's own picture; null when it is left as it is. `updateDemo` only for
   * "Save and Update Demo". Ask `staysOpen` once all of it is saved, before closing the form: see useUnsavedChanges.
   */
  onSubmit: (
    input: RecipeInput,
    photo: PhotoChange | null,
    updateDemo: boolean,
    staysOpen: () => boolean
  ) => Promise<void>;
  /** The demo shows the recipe. Counts as it is when the form opens, so that no button moves under a press. */
  inDemo?: boolean;
  /** The user's own tags, for the tag box to offer. */
  knownTags?: readonly string[];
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
  inDemo = false,
  knownTags = [],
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

  const { unsaved, stayedOpen, sending } = useUnsavedChanges({ fields, quickPaste, pasteRecipe, photo });
  const dirty = unsaved !== null;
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
  useDialogEscape(panelRef, requestClose);

  // A new recipe becomes an edit when the form stays open after its save. The paste box may hold text by then.
  const [wasNew] = useState(!initial);
  const [wasInDemo] = useState(inDemo);
  const [updatesDemo, setUpdatesDemo] = useState(false);
  const save = async (updateDemo: boolean) => {
    setUpdatesDemo(updateDemo);
    // The button is disabled then, but the recipe would be saved without the photo.
    if (photo.preparing) return;
    if (!details.title.trim()) {
      setError({ message: TITLE_MISSING });
      return;
    }
    setError(null);
    if (!checkLinks(details, initial)) return;

    // Lines left in the quick-paste box are saved too. They become rows first, so that a second
    // try after a failed save sends the same recipe, ingredient ids included.
    const input = buildRecipeInput({ ...fields, ingredients: quickPaste.append() });
    const sent = sending(input);
    try {
      await onSubmit(input, photo.change, updateDemo, sent.staysOpen);
    } catch (err) {
      reportError('Save recipe', err);
      photo.noteFailedSave(err);
      // A new recipe still being saved (409) keeps the form open and asks for its button to be
      // pressed again, which resends the same key, so it cannot save twice.
      setError({ message: formSaveErrorMessage(err, !initial, sent.hasNewer()) });
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void save(false);
  };
  const saveAndUpdateDemo = () => {
    // Only a submit button makes the browser check the fields by itself.
    if (panelRef.current?.reportValidity()) void save(true);
  };

  const saveLabel = initial ? 'Save Changes' : 'Create Recipe';
  let savingFor: 'save' | 'demo' | null = null;
  if (saving) savingFor = updatesDemo ? 'demo' : 'save';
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
        onSubmit={handleSubmit}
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

          {wasNew && <PasteRecipe box={pasteRecipe} saveLabel={saveLabel} />}

          <RecipeFormDetailsFields
            details={details}
            setField={setField}
            linkErrors={linkErrors}
            clearLinkError={clearLinkError}
            hasOwnPhoto={photo.hasPhoto}
            knownTags={knownTags}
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

        <RecipeFormNewerNote shown={stayedOpen && !saving && !shownError} unsaved={unsaved} demoWaits={updatesDemo} />
        <RecipeFormFooter
          saveLabel={saveLabel}
          saving={savingFor}
          waits={photo.preparing}
          inDemo={wasInDemo}
          onCancel={requestClose}
          onSaveAndUpdateDemo={saveAndUpdateDemo}
        />
      </form>
    </div>
  );
}
