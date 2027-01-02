import { useState } from 'react';
import type { Recipe } from '../types/recipe';

/**
 * Whether the recipe form is open, and the recipe it edits (null for a new recipe). Opening it
 * calls `startEditing` first, so the save captures the version the form was filled from: a
 * list reload while the form is open must not change the If-Match the edit is sent with.
 */
export function useRecipeForm(startEditing: (recipe: Recipe | null) => void) {
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);
  const [showForm, setShowForm] = useState(false);

  const openForm = (recipe: Recipe | null) => {
    startEditing(recipe);
    setEditingRecipe(recipe);
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingRecipe(null);
  };

  /**
   * Closes the form after a save; or, given the recipe just saved, a new one included, goes on with it: the
   * next save is an update of it. Without `startEditing`, as useRecipeSave has noted the saved version itself.
   */
  const endSave = (continueWith?: Recipe) => {
    if (continueWith) setEditingRecipe(continueWith);
    else closeForm();
  };

  return { showForm, editingRecipe, openForm, closeForm, endSave };
}
