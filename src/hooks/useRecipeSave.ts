import { useRef, useState } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import type { VersionedRecipe } from '../api/recipesApi';
import { errorMessage, isAlreadyGone, isPreconditionFailed, reportError } from '../utils/errors';
import type { Recipe, RecipeInput } from '../types/recipe';
import { withSavedFirst } from '../utils/recipeList';
import { trackWrite } from '../utils/writesInFlight';
import {
  DEFAULT_RECIPE_API,
  finishKeyedCreate,
  removeDeletedElsewhere,
  showLatest,
  type RecipeMutationContext,
} from './recipeMutationContext';
import { useSessionRuns } from './useSessionRuns';
import { useSubmissionKey } from './useSubmissionKey';

export interface RecipeSaveContext extends RecipeMutationContext {
  /**
   * Called with each recipe just created or copied, before its message. Returns true if it cleared
   * a search or filters that hid the recipe (useRecipeFilters' showRecipe).
   */
  onCreated?: (recipe: Recipe) => boolean;
}

/** The message for a new recipe, which says so when the search and filters had to be cleared. */
export const createdMessage = (message: string, filtersCleared = false): string =>
  filtersCleared ? `${message}. The search and filters were cleared to show it.` : message;

/** A form save refused because the recipe changed elsewhere since the form was opened. */
export interface SaveConflict {
  /** The recipe as it was when the form opened. */
  recipe: Recipe;
  /** The user's edits, kept so "Keep my changes" can resend them. */
  input: RecipeInput;
  /** The recipe's current version, from the 412 response; null if it sent none. */
  currentEtag: string | null;
  closeForm: () => void;
}

// Returns true when the save is done and the form should close.
type SaveWork = (isCurrent: () => boolean) => Promise<boolean>;

/**
 * Saving the recipe form, and resolving a save that conflicts with a change made elsewhere.
 * `saving` is true while a save runs and always ends, whether it succeeds, fails or times out, or
 * its session ends first.
 */
export function useRecipeSave(ctx: RecipeSaveContext) {
  const { storageMode, captureSession, notify, setRecipes, setSelectedRecipe, versions } = ctx;
  const api = ctx.api ?? DEFAULT_RECIPE_API;
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const runs = useSessionRuns(captureSession);
  const submissionKey = useSubmissionKey();
  // The version of the recipe the open form was filled from. Captured when the form opens, not
  // read at save time: a list reload while the form is open records a newer version, and
  // sending that would let this form's stale edits overwrite the newer recipe unchallenged.
  const editVersion = useRef<{ id: string; etag: string | undefined } | null>(null);

  /** Call when the form opens: for an edit, remembers the version the form starts from. */
  const startEditing = (recipe: Recipe | null) => {
    editVersion.current = recipe ? { id: recipe.id, etag: versions.get(recipe.id) } : null;
  };

  const versionForEdit = (editing: Recipe) =>
    editVersion.current?.id === editing.id ? editVersion.current.etag : versions.get(editing.id);

  const runSave = async (work: SaveWork, closeForm: () => void) => {
    // `saving` disables the button only after a re-render; a fast double-click gets here twice
    // before that, and the second click must not send a second save.
    const run = runs.begin('save');
    if (!run) return;
    try {
      if ((await work(run.isCurrent)) && run.isCurrent()) closeForm();
    } finally {
      runs.end(run);
    }
  };

  // ifMatch undefined means no version is known: the PUT goes without If-Match, as before.
  const updateWork =
    (input: RecipeInput, editing: Recipe, ifMatch: string | undefined, closeForm: () => void): SaveWork =>
    async (isCurrent) => {
      let saved: VersionedRecipe;
      try {
        saved = await trackWrite(getCurrentSession()?.userId, () =>
          api.updateRecipe(editing.id, input, editing, storageMode, ifMatch)
        );
      } catch (err) {
        // A 412 is not a failure to report: the form stays open and the user chooses.
        if (!isPreconditionFailed(err)) throw err;
        if (isCurrent()) setConflict({ recipe: editing, input, currentEtag: err.etag, closeForm });
        return false;
      }
      if (!isCurrent()) return false;
      versions.set(saved.recipe.id, saved.etag);
      setRecipes((prev) => prev.map((r) => (r.id === saved.recipe.id ? saved.recipe : r)));
      setSelectedRecipe(saved.recipe);
      notify('Recipe updated');
      return true;
    };

  const createWork =
    (input: RecipeInput): SaveWork =>
    async (isCurrent) => {
      const created = await finishKeyedCreate(
        () =>
          trackWrite(getCurrentSession()?.userId, () =>
            api.createRecipe(input, storageMode, () => submissionKey.keyFor(input))
          ),
        submissionKey.reset,
        isCurrent
      );
      if (!created) return false;
      versions.set(created.recipe.id, created.etag);
      // A repeated save can answer with a recipe that a reload has already listed.
      setRecipes((prev) => withSavedFirst(prev, [created.recipe]));
      notify(createdMessage('Recipe saved', ctx.onCreated?.(created.recipe)));
      return true;
    };

  /**
   * Saves the form: an update when `editing` is set, otherwise a new recipe. Errors reach the
   * form, which shows them and keeps the input; for a new recipe still being saved (409) it asks
   * the user to press Save again, which reuses the key while the input is unchanged. An update
   * refused because the recipe changed elsewhere (412) opens the conflict dialog instead.
   */
  const handleSave = (input: RecipeInput, editing: Recipe | null, closeForm: () => void) =>
    runSave(
      editing ? updateWork(input, editing, versionForEdit(editing), closeForm) : createWork(input),
      closeForm
    );

  /** The recipe in conflict turned out deleted elsewhere: drop it, the dialog and the form. */
  const closeAsDeleted = (c: SaveConflict) => {
    removeDeletedElsewhere(ctx, c.recipe.id);
    setConflict(null);
    c.closeForm();
  };

  // The two resolutions run from clicks in the conflict dialog, so like the other click
  // handlers they are the UI boundary: every error is logged and shown in a toast. Once the
  // session has changed it is only logged: the toast would be the next person's.

  /** "Keep my changes": resend the edits, conditional on the version that refused them. */
  const keepMyChanges = async () => {
    const c = conflict;
    if (!c) return;
    const run = runs.begin('resolve');
    if (!run) return;
    const { isCurrent } = run;
    try {
      // The 412 should carry the current version; if it did not, read it.
      const etag = c.currentEtag ?? (await api.getRecipe(c.recipe.id, storageMode)).etag;
      // runSave would take the next person's session for its own and save these edits there.
      if (!isCurrent()) return;
      setConflict(null);
      await runSave(updateWork(c.input, c.recipe, etag ?? undefined, c.closeForm), c.closeForm);
    } catch (err) {
      // A 404, from the read or from the resent PUT: the recipe was deleted elsewhere, so there
      // is nothing left to keep the changes in.
      if (isAlreadyGone(err) && isCurrent()) {
        closeAsDeleted(c);
        return;
      }
      reportError('Save recipe', err);
      if (isCurrent()) notify(errorMessage(err, 'Could not save recipe.'));
    } finally {
      runs.end(run);
    }
  };

  /** "Load their version": show the recipe as stored now and drop the edits. */
  const loadTheirVersion = async () => {
    const c = conflict;
    if (!c) return;
    const run = runs.begin('resolve');
    if (!run) return;
    const { isCurrent } = run;
    try {
      const latest = await api.getRecipe(c.recipe.id, storageMode);
      if (!isCurrent()) return;
      showLatest(ctx, latest);
      setConflict(null);
      c.closeForm();
      notify('Loaded the latest version of this recipe.');
    } catch (err) {
      if (isAlreadyGone(err) && isCurrent()) {
        closeAsDeleted(c);
        return;
      }
      reportError('Load latest recipe', err);
      if (isCurrent()) notify(errorMessage(err, 'Could not load the latest version.'));
    } finally {
      runs.end(run);
    }
  };

  /** Closes the conflict dialog and returns to the form with the edits, unsaved. */
  const dismissConflict = () => setConflict(null);

  return {
    saving: runs.active.has('save'),
    startEditing,
    handleSave,
    conflict,
    resolving: runs.active.has('resolve'),
    keepMyChanges,
    loadTheirVersion,
    dismissConflict,
    /** After all recipes were deleted: saving the same new recipe again is a new action. */
    forgetSubmission: submissionKey.reset,
  };
}
