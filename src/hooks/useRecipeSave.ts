import { useRef, useState } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { stableStringify } from '../api/idempotencyKey';
import type { VersionedRecipe } from '../api/recipesApi';
import { isAlreadyGone, isPreconditionFailed, openFormErrorMessage, reportError } from '../utils/errors';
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
import { PhotoNotSavedError, savePhotoChange, type PhotoChange } from './recipePhotoSave';
import { useSessionRuns } from './useSessionRuns';
import { useSubmissionKey } from './useSubmissionKey';

export interface RecipeSaveContext extends RecipeMutationContext {
  /**
   * Called with each recipe just created or copied, before its message. Returns true if it cleared
   * a search or filters that hid the recipe (useRecipeFilters' showRecipe).
   */
  onCreated?: (recipe: Recipe) => boolean;
}

interface UseRecipeSaveOptions extends RecipeSaveContext {
  /** Tells a refresh of the list that this recipe is being changed meanwhile (RecipeChanges.during). */
  trackChange: <T>(id: string, change: () => Promise<T>) => Promise<T>;
}

/** The message for a new recipe, which says so when the search and filters had to be cleared. */
const createdMessage = (message: string, filtersCleared = false): string =>
  filtersCleared ? `${message}. The search and filters were cleared to show it.` : message;

/** A form save refused because the recipe changed elsewhere since the form was opened. */
export interface SaveConflict extends FormSave {
  /** The recipe as it was when the form opened. */
  recipe: Recipe;
  /** The recipe's current version, from the 412 response; null if it sent none. */
  currentEtag: string | null;
}

/**
 * Closes the form. With the recipe just saved it may return false instead: something was typed during the
 * save, and the form stays open with it as an edit of that recipe. Without one it always closes: for "Load
 * their version", and a recipe deleted elsewhere.
 */
export type CloseForm = (saved?: Recipe) => boolean | void;

/** What the form saves. A conflict keeps it, so "Keep my changes" can resend it. */
interface FormSave {
  input: RecipeInput;
  photo: PhotoChange | null;
  closeForm: CloseForm;
  /** The form is for a new recipe, also once that is saved and only its picture is not. */
  isNew: boolean;
  /** Called last, and only when everything in the form was saved, also by "Keep my changes". */
  onSaved?: (recipe: Recipe) => void;
}

interface SavedWithoutPhoto {
  recipe: Recipe;
  content: string;
  /** The picture may have been saved all the same, and the recipe may have a newer version by it. */
  unclear: boolean;
}

/** What the picture's own save does not change: the same in two versions when nobody edited in between. */
const withoutPhoto = (recipe: Recipe) => stableStringify({ ...recipe, photo: null, updatedAt: null });

/** Saves the form's recipe, without its picture. Null when the save stops here and the form stays open. */
type SaveWork = (isCurrent: () => boolean) => Promise<Recipe | null>;

/**
 * Saving the recipe form, and resolving a save that conflicts with a change made elsewhere.
 * `saving` is true while a save runs and always ends, whether it succeeds, fails or times out, or
 * its session ends first.
 *
 * The recipe goes first and its picture after it, because the API stores a picture only with a recipe
 * it has. When only the picture fails, the form stays open, and Save sends no more than what is missing.
 */
export function useRecipeSave(ctx: UseRecipeSaveOptions) {
  const { storageMode, captureSession, notify, setRecipes, setSelectedRecipe, versions } = ctx;
  const api = ctx.api ?? DEFAULT_RECIPE_API;
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const runs = useSessionRuns(captureSession);
  const submissionKey = useSubmissionKey();
  // The version of the recipe the open form was filled from. Captured when the form opens, not
  // read at save time: a list reload while the form is open records a newer version, and
  // sending that would let this form's stale edits overwrite the newer recipe unchallenged.
  const editVersion = useRef<{ id: string; etag: string | undefined } | null>(null);
  // The recipe of the open form once it is saved and only its picture is not, with what was saved.
  const savedWithoutPhoto = useRef<SavedWithoutPhoto | null>(null);

  /** Call when the form opens: for an edit, remembers the version the form starts from. */
  const startEditing = (recipe: Recipe | null) => {
    editVersion.current = recipe ? { id: recipe.id, etag: versions.get(recipe.id) } : null;
    savedWithoutPhoto.current = null;
  };

  /** Records a recipe as just stored: in the list, and as what the open form now starts from. */
  const recordSaved = ({ recipe, etag }: VersionedRecipe) => {
    versions.set(recipe.id, etag);
    editVersion.current = { id: recipe.id, etag: etag ?? undefined };
    setRecipes((prev) => prev.map((r) => (r.id === recipe.id ? recipe : r)));
  };

  /**
   * Goes on from the recipe as it is now, after a picture that may have been saved. Not when somebody
   * edited it since: the version then stays the old one, and the next save finds the conflict.
   */
  const catchUp = (latest: VersionedRecipe) => {
    const saved = savedWithoutPhoto.current;
    if (!saved || withoutPhoto(saved.recipe) !== withoutPhoto(latest.recipe)) return;
    saved.recipe = latest.recipe;
    recordSaved(latest);
  };

  const versionForEdit = (editing: Recipe) =>
    editVersion.current?.id === editing.id ? editVersion.current.etag : versions.get(editing.id);

  const runSave = async (work: SaveWork, { input, photo, closeForm, isNew, onSaved }: FormSave) => {
    // `saving` disables the button only after a re-render; a fast double-click gets here twice
    // before that, and the second click must not send a second save.
    const run = runs.begin('save');
    if (!run) return;
    const { isCurrent } = run;
    try {
      let recipe = await work(isCurrent);
      if (!recipe || !isCurrent()) return;
      if (photo) {
        const stored = recipe;
        // An earlier try without an answer can still arrive, whatever comes of this one.
        const unclear = savedWithoutPhoto.current?.unclear ?? false;
        savedWithoutPhoto.current = { recipe, content: stableStringify(input), unclear };
        const saved = await ctx.trackChange(stored.id, () =>
          savePhotoChange(api, stored, photo, { storageMode, isCurrent, isNew })
        );
        if (!isCurrent()) return;
        recordSaved(saved);
        recipe = saved.recipe;
      }
      savedWithoutPhoto.current = null;
      if (closeForm(recipe) === false) return;
      // Only now: its window would open behind the form while that is open.
      if (!isNew) setSelectedRecipe(recipe);
      onSaved?.(recipe);
    } catch (err) {
      // Deleted elsewhere since it was saved: a new recipe is then saved anew by the next try.
      if (isAlreadyGone(err)) savedWithoutPhoto.current = null;
      if (err instanceof PhotoNotSavedError && savedWithoutPhoto.current && isCurrent()) {
        savedWithoutPhoto.current.unclear ||= err.unclear;
        if (err.latest) catchUp(err.latest);
        // The picture may have given it a newer version, and with the old one the next favorite or rating
        // would be refused. The open form keeps the old one (editVersion), to find somebody else's edit.
        else if (err.unclear) versions.delete(savedWithoutPhoto.current.recipe.id);
      }
      throw err;
    } finally {
      runs.end(run);
    }
  };

  // ifMatch undefined means no version is known: the PUT goes without If-Match, as before.
  const updateWork =
    (editing: Recipe, ifMatch: string | undefined, form: FormSave): SaveWork =>
    async (isCurrent) => {
      let saved: VersionedRecipe;
      try {
        saved = await trackWrite(getCurrentSession()?.userId, () =>
          api.updateRecipe(editing.id, form.input, editing, storageMode, ifMatch)
        );
      } catch (err) {
        // A 412 is not a failure to report: the form stays open and the user chooses.
        if (!isPreconditionFailed(err)) throw err;
        if (isCurrent()) setConflict({ ...form, recipe: editing, currentEtag: err.etag });
        return null;
      }
      if (!isCurrent()) return null;
      recordSaved(saved);
      notify('Recipe updated');
      return saved.recipe;
    };

  /** An update of a recipe whose picture may have been saved meanwhile, or is only now. */
  const updateAfterUnclearPhoto =
    (saved: SavedWithoutPhoto, form: FormSave): SaveWork =>
    async (isCurrent) => {
      const latest = await api.getRecipe(saved.recipe.id, storageMode);
      if (!isCurrent()) return null;
      catchUp(latest);
      return await updateWork(saved.recipe, versionForEdit(saved.recipe), form)(isCurrent);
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
      if (!created) return null;
      recordSaved(created);
      // A repeated save can answer with a recipe that a reload has already listed.
      setRecipes((prev) => withSavedFirst(prev, [created.recipe]));
      notify(createdMessage('Recipe saved', ctx.onCreated?.(created.recipe)));
      return created.recipe;
    };

  /**
   * Saves the form: an update when `editing` is set, otherwise a new recipe. Errors reach the
   * form, which shows them and keeps the input; for a new recipe still being saved (409) it asks
   * the user to press its button again, which reuses the key while the input is unchanged. An update
   * refused because the recipe changed elsewhere (412) opens the conflict dialog instead.
   *
   * A picture that fails after the recipe was saved is a PhotoNotSavedError. Saving again then goes on
   * from there: the recipe is not sent again unless it was changed since, and then as an update, so a
   * new recipe is never saved twice.
   */
  const handleSave = (
    input: RecipeInput,
    editing: Recipe | null,
    closeForm: CloseForm,
    photo: PhotoChange | null = null,
    onSaved?: (recipe: Recipe) => void
  ) => {
    const saved = savedWithoutPhoto.current;
    // The form has no picture any more, but one it sent may be stored. It is not told so after a conflict.
    const change = photo ?? (saved?.unclear ? { kind: 'remove' as const } : null);
    const form: FormSave = { input, photo: change, closeForm, isNew: editing === null, onSaved };
    if (saved?.content === stableStringify(input)) return runSave(async () => saved.recipe, form);
    if (saved?.unclear) return runSave(updateAfterUnclearPhoto(saved, form), form);
    const stored = saved?.recipe ?? editing;
    return runSave(stored ? updateWork(stored, versionForEdit(stored), form) : createWork(input), form);
  };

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
      await runSave(updateWork(c.recipe, etag ?? undefined, c), c);
    } catch (err) {
      // A 404, from the read or from the resent PUT: the recipe was deleted elsewhere, so there
      // is nothing left to keep the changes in.
      if (isAlreadyGone(err) && isCurrent()) {
        closeAsDeleted(c);
        return;
      }
      reportError('Save recipe', err);
      if (isCurrent()) notify(openFormErrorMessage(err, 'Could not save recipe.', c.isNew));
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
      // Its window was closed when the form opened, and the dialog says that it shows the recipe.
      setSelectedRecipe(latest.recipe);
      setConflict(null);
      c.closeForm();
      notify('Loaded the latest version of this recipe.');
    } catch (err) {
      if (isAlreadyGone(err) && isCurrent()) {
        closeAsDeleted(c);
        return;
      }
      reportError('Load latest recipe', err);
      if (isCurrent()) notify(openFormErrorMessage(err, 'Could not load the latest version.'));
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
