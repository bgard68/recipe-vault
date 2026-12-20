import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createRecipe, deleteRecipe, updateRecipe } from '../api/recipesApi';
import { errorMessage, reportError } from '../utils/errors';
import type { Recipe, RecipeInput, StorageMode } from '../types/recipe';

interface UseRecipeMutationsOptions {
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  setSelectedRecipe: Dispatch<SetStateAction<Recipe | null>>;
}

/**
 * Saving, favoriting, rating, duplicating and deleting a recipe. Each change updates the list
 * (and the open detail dialog) only if the session it started in is still current.
 */
export function useRecipeMutations({
  storageMode,
  captureSession,
  notify,
  setRecipes,
  setSelectedRecipe,
}: UseRecipeMutationsOptions) {
  const [saving, setSaving] = useState(false);
  const favoritesInFlight = useRef(new Set<string>());
  const ratingsInFlight = useRef(new Set<string>());
  const duplicatesInFlight = useRef(new Set<string>());

  /** Saves the form: an update when `editing` is set, otherwise a new recipe. */
  const handleSave = async (input: RecipeInput, editing: Recipe | null, closeForm: () => void) => {
    const isCurrent = captureSession();
    setSaving(true);
    try {
      if (editing) {
        const updated = await updateRecipe(editing.id, input, editing, storageMode);
        if (!isCurrent()) return;
        setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        setSelectedRecipe(updated);
        notify('Recipe updated');
      } else {
        const created = await createRecipe(input, storageMode);
        if (!isCurrent()) return;
        setRecipes((prev) => [created, ...prev]);
        notify('Recipe saved');
      }
      closeForm();
    } finally {
      setSaving(false);
    }
  };

  // These handlers run from click events, so a rejected promise would otherwise vanish as an
  // unhandled rejection and the user would never learn that the change was not saved. They are
  // the UI boundary, so they catch everything: nothing is swallowed, every error is logged with
  // reportError and its message shown in a toast.
  const handleToggleFavorite = async (recipe: Recipe) => {
    // Ignore further clicks on this recipe's heart until its request finishes: each click sends
    // !recipe.favorite from the same snapshot, so a quick second click would send the same value
    // again instead of undoing the first.
    if (favoritesInFlight.current.has(recipe.id)) return;
    favoritesInFlight.current.add(recipe.id);
    const isCurrent = captureSession();
    try {
      const updated = await updateRecipe(
        recipe.id,
        { favorite: !recipe.favorite },
        recipe,
        storageMode
      );
      if (!isCurrent()) return;
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      // Functional update: the dialog may have been closed (or another recipe opened) while
      // the request was in flight; only refresh it if it still shows this recipe.
      setSelectedRecipe((cur) => (cur?.id === updated.id ? updated : cur));
    } catch (err) {
      reportError('Update favorite', err);
      notify(errorMessage(err, 'Could not update favorite'));
    } finally {
      favoritesInFlight.current.delete(recipe.id);
    }
  };

  const handleRate = async (recipe: Recipe, rating: number) => {
    // One rating request per recipe at a time: two in flight could finish in either order and
    // leave the older rating saved. Clicks during the request are ignored, as for favorites.
    if (ratingsInFlight.current.has(recipe.id)) return;
    ratingsInFlight.current.add(recipe.id);
    const isCurrent = captureSession();
    try {
      const updated = await updateRecipe(recipe.id, { rating }, recipe, storageMode);
      if (!isCurrent()) return;
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      // Functional update: the dialog may have been closed (or another recipe opened) while
      // the request was in flight; only refresh it if it still shows this recipe.
      setSelectedRecipe((cur) => (cur?.id === updated.id ? updated : cur));
    } catch (err) {
      reportError('Save rating', err);
      notify(errorMessage(err, 'Could not save rating'));
    } finally {
      ratingsInFlight.current.delete(recipe.id);
    }
  };

  const handleDuplicate = async (recipe: Recipe) => {
    // A second click while the copy is being saved would create a second copy.
    if (duplicatesInFlight.current.has(recipe.id)) return;
    duplicatesInFlight.current.add(recipe.id);
    try {
      await duplicateRecipe(recipe);
    } catch (err) {
      reportError('Duplicate recipe', err);
      notify(errorMessage(err, 'Could not duplicate recipe'));
    } finally {
      duplicatesInFlight.current.delete(recipe.id);
    }
  };

  const duplicateRecipe = async (recipe: Recipe) => {
    const isCurrent = captureSession();
    const copy = await createRecipe(
      {
        title: `${recipe.title} (Copy)`,
        description: recipe.description,
        category: recipe.category,
        difficulty: recipe.difficulty,
        prepTime: recipe.prepTime,
        cookTime: recipe.cookTime,
        servings: recipe.servings,
        rating: recipe.rating,
        favorite: false,
        tags: [...recipe.tags],
        ingredients: recipe.ingredients.map((i) => ({ ...i })),
        steps: [...recipe.steps],
        notes: recipe.notes,
        imageUrl: recipe.imageUrl,
        sourceUrl: recipe.sourceUrl,
      },
      storageMode
    );
    if (!isCurrent()) return;
    setRecipes((prev) => [copy, ...prev]);
    setSelectedRecipe(copy);
    notify('Recipe duplicated');
  };

  const handleDelete = async (recipe: Recipe) => {
    const isCurrent = captureSession();
    try {
      await deleteRecipe(recipe.id, storageMode);
      if (!isCurrent()) return;
      setRecipes((prev) => prev.filter((r) => r.id !== recipe.id));
      setSelectedRecipe((cur) => (cur?.id === recipe.id ? null : cur));
      notify('Recipe deleted');
    } catch (err) {
      reportError('Delete recipe', err);
      notify(errorMessage(err, 'Could not delete recipe'));
    }
  };

  return { saving, handleSave, handleToggleFavorite, handleRate, handleDuplicate, handleDelete };
}
