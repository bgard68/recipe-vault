// useRecipeForm wired to the real useRecipeMutations, as App wires it: opening the form for an
// edit must capture the recipe's version then, so a reload while the form is open does not move
// the If-Match the save is sent with.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeForm } from '../src/hooks/useRecipeForm.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError } from '../src/utils/errors.ts';

afterEach(cleanup);

const recipe = (overrides = {}) => ({
  id: 'r1',
  userId: 'u1',
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 3,
  favorite: false,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

const input = (overrides = {}) => {
  const { id: _id, userId: _u, createdAt: _c, updatedAt: _up, ...rest } = recipe(overrides);
  return rest;
};

function setup({ versions, updateRecipe }) {
  const updateCalls = [];
  const unexpected = (name) => () => Promise.reject(new Error(`unexpected ${name}`));
  const api = {
    createRecipe: unexpected('createRecipe'),
    deleteRecipe: unexpected('deleteRecipe'),
    getRecipe: unexpected('getRecipe'),
    updateRecipe: (...args) => {
      updateCalls.push(args);
      return updateRecipe(...args);
    },
  };
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState([recipe()]);
    const [, setSelectedRecipe] = useState(null);
    const mutations = useRecipeMutations({
      storageMode: 'api',
      captureSession: () => () => true,
      notify: () => undefined,
      setRecipes,
      setSelectedRecipe,
      versions,
      api,
    });
    const form = useRecipeForm(mutations.startEditing);
    return { recipes, mutations, form };
  });
  return { result, updateCalls };
}

test('openForm captures the version the form opened with, so a later reload does not change If-Match', async () => {
  const versions = new RecipeVersions();
  versions.set('r1', '"opened"');
  const { result, updateCalls } = setup({
    versions,
    updateRecipe: () => Promise.reject(new ApiError('The recipe was changed.', 412, { etag: '"reloaded"' })),
  });

  act(() => result.current.form.openForm(recipe()));
  assert.equal(result.current.form.showForm, true);
  assert.equal(result.current.form.editingRecipe?.id, 'r1');

  versions.set('r1', '"reloaded"'); // a list reload while the form is open brings a newer ETag

  const { editingRecipe, closeForm } = result.current.form;
  await act(() => result.current.mutations.handleSave(input({ title: 'Stale' }), editingRecipe, closeForm));

  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0][4], '"opened"', 'If-Match is the version from when the form opened');
  assert.ok(result.current.mutations.conflict, 'the stale edit is refused and the conflict dialog opens');
  assert.equal(result.current.form.showForm, true, 'the form stays open with the edits');
});

test('openForm(null) for a new recipe opens an empty form, and closeForm closes it', () => {
  const { result } = setup({ versions: new RecipeVersions(), updateRecipe: () => Promise.reject(new Error('unused')) });
  act(() => result.current.form.openForm(null));
  assert.equal(result.current.form.showForm, true);
  assert.equal(result.current.form.editingRecipe, null);
  act(() => result.current.form.closeForm());
  assert.equal(result.current.form.showForm, false);
});
