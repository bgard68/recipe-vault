// A recipe saved in a window over the meal plan or the shopping list: a copy leaves that view on
// screen, a new recipe goes to the recipes. The real view, filter and mutation hooks, wired as
// App.tsx wires them.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useAppView } from '../src/hooks/useAppView.ts';
import { useRecipeFilters } from '../src/hooks/useRecipeFilters.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { useViewBehindWindow } from '../src/hooks/useViewBehindWindow.ts';

afterEach(cleanup);

const SOUP = {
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
  favorite: true,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const COPIED = 'Copy saved as "Soup (Copy)".';
const ORIGINAL = "You're still viewing the original.";

/** The window is open over `view`, and only favorites are shown, which hides whatever is saved. */
function openOver(view) {
  const toasts = [];
  const api = { createRecipe: async (input) => ({ recipe: { ...SOUP, favorite: false, ...input, id: 'new' }, etag: '"1"' }) };
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState([SOUP]);
    const [selectedRecipe, setSelectedRecipe] = useState(SOUP);
    const [versions] = useState(() => new RecipeVersions());
    const filters = useRecipeFilters(recipes);
    const appView = useAppView();
    const onCreated = useViewBehindWindow({
      view: appView.view,
      windowOpen: true,
      mainRef: appView.mainRef,
      resetView: appView.resetView,
      showRecipe: filters.showRecipe,
    });
    const mutations = useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => () => true,
      notify: (message) => toasts.push(message),
      recipes,
      setRecipes,
      selectedRecipe,
      setSelectedRecipe,
      versions,
      api,
      onCreated,
    });
    return { appView, filters, mutations };
  });
  act(() => {
    result.current.appView.changeView(view);
    result.current.filters.toggleFavoritesOnly();
  });
  return { result, toasts, shown: () => result.current.filters.filteredRecipes.map((r) => r.id) };
}

for (const view of ['meal-plan', 'shopping-list']) {
  test(`a copy made over the ${view} leaves it on screen, and does not say the copy is shown`, async () => {
    const { result, toasts, shown } = openOver(view);
    await act(() => result.current.mutations.handleDuplicate(SOUP));
    assert.equal(result.current.appView.view, view);
    assert.deepEqual(toasts, [`${COPIED} ${ORIGINAL}`]);
    assert.ok(shown().includes('new'), 'no filter hides it when the user goes to the recipes');
  });

  test(`a new recipe saved over the ${view} is still shown in the recipes, and the message says so`, async () => {
    const { result, toasts, shown } = openOver(view);
    await act(() => result.current.mutations.handleSave({ title: 'Pie' }, null, () => undefined));
    assert.equal(result.current.appView.view, 'recipes');
    assert.deepEqual(toasts, ['Recipe saved. The search and filters were cleared to show it.']);
    assert.ok(shown().includes('new'));
  });
}

test('a copy made over the recipes is shown there, and the message says so', async () => {
  const { result, toasts, shown } = openOver('recipes');
  await act(() => result.current.mutations.handleDuplicate(SOUP));
  assert.equal(result.current.appView.view, 'recipes');
  assert.deepEqual(toasts, [`${COPIED} The search and filters were cleared to show the copy. ${ORIGINAL}`]);
  assert.ok(shown().includes('new'));
});
