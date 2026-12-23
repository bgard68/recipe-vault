// A recipe just created or copied is on screen: a search or filter that would hide it is cleared,
// and the message says so. The real filter and mutation hooks, wired as App.tsx wires them.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeFilters } from '../src/hooks/useRecipeFilters.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { holidayOf } from '../src/utils/holidays.ts';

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
  favorite: true,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});
const PIE = recipe({ id: 'pie', title: 'Pie', category: 'Dessert', favorite: false });
const NOTE = ' The search and filters were cleared to show it.';

function setup(created, answer = async () => ({ recipe: created, etag: '"1"' })) {
  const toasts = [];
  const versions = new RecipeVersions();
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState([recipe()]);
    const [, setSelectedRecipe] = useState(null);
    const filters = useRecipeFilters(recipes);
    const mutations = useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => () => true,
      notify: (message) => toasts.push(message),
      recipes,
      setRecipes,
      setSelectedRecipe,
      versions,
      api: { createRecipe: answer },
      onCreated: filters.showRecipe,
    });
    return { filters, mutations };
  });
  const shown = () => result.current.filters.filteredRecipes.map((r) => r.id);
  const chosen = () => {
    const { search, category, favoritesOnly, sortBy } = result.current.filters;
    return { search, category, favoritesOnly, sortBy };
  };
  return { result, toasts, shown, chosen };
}
const save = (view) => act(() => view.result.current.mutations.handleSave({ title: 'Pie' }, null, () => undefined));

const HIDING = {
  'a search': (filters) => filters.setSearch('soup'),
  'a category': (filters) => filters.setCategory('Dinner'),
  'a holiday': (filters) => filters.setHoliday(holidayOf('easter')),
  'favorites only': (filters) => filters.toggleFavoritesOnly(),
};
for (const [name, hide] of Object.entries(HIDING)) {
  test(`a new recipe hidden by ${name} is shown, and the message says how`, async () => {
    const view = setup(PIE);
    act(() => {
      hide(view.result.current.filters);
      view.result.current.filters.setSortBy('title');
    });
    await save(view);
    assert.deepEqual(view.shown(), ['pie', 'r1']);
    assert.deepEqual(view.toasts, [`Recipe saved.${NOTE}`]);
    assert.deepEqual(view.chosen(), { search: '', category: 'All', favoritesOnly: false, sortBy: 'title' });
  });
}

test('filters that show the new recipe stay, and the message is the usual one', async () => {
  const view = setup(PIE);
  act(() => view.result.current.filters.setSearch('pi'));
  await save(view);
  assert.deepEqual(view.shown(), ['pie']);
  assert.equal(view.chosen().search, 'pi');
  assert.deepEqual(view.toasts, ['Recipe saved']);
});

test('a copy, which is never a favorite, is shown when only favorites were', async () => {
  const view = setup(recipe({ id: 'copy', title: 'Soup (Copy)', favorite: false }));
  act(() => view.result.current.filters.toggleFavoritesOnly());
  await act(() => view.result.current.mutations.handleDuplicate(recipe()));
  assert.ok(view.shown().includes('copy'));
  assert.deepEqual(view.toasts, [
    'Copy saved as "Soup (Copy)". The search and filters were cleared to show the copy.',
  ]);
});

test('the filters that count are those at the end of the save, not at its start', async () => {
  let finish;
  const view = setup(PIE, () => new Promise((resolve) => (finish = resolve)));
  let done;
  await act(async () => {
    done = view.result.current.mutations.handleDuplicate(recipe());
  });
  act(() => view.result.current.filters.setSearch('soup'));
  await act(async () => {
    finish({ recipe: PIE, etag: '"1"' });
    await done;
  });
  assert.ok(view.shown().includes('pie'));
});
