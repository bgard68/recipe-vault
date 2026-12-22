// Duplicate's idempotency key: a copy whose answer was lost may be saved already, so clicking
// Duplicate again must repeat that copy, not make a second one. Also which recipes have a quick
// update in flight, which Edit waits for.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError, RequestTimeoutError } from '../src/utils/errors.ts';

const originalError = console.error;
beforeEach(() => {
  console.error = () => undefined; // The failures below are logged by design.
});
afterEach(() => {
  cleanup();
  console.error = originalError;
});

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
const copyOf = (id) => ({ recipe: recipe({ id, title: 'Soup (Copy)' }), etag: '"c"' });
const timeout = () => new RequestTimeoutError(30_000, null);

/** Runs the hook; createRecipe records each key and takes its outcome from `outcomes`. */
function setup({ outcomes = [], updateRecipe, initial = [recipe()] } = {}) {
  const keys = [];
  const toasts = [];
  const api = {
    createRecipe: async (_input, _mode, getKey) => {
      keys.push(getKey());
      const next = outcomes.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    updateRecipe,
  };
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState(initial);
    const [versions] = useState(() => new RecipeVersions());
    const mutations = useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => () => true,
      notify: (m) => toasts.push(m),
      recipes,
      setRecipes,
      setSelectedRecipe: () => undefined,
      versions,
      api,
    });
    return { recipes, mutations };
  });
  const duplicate = (r = recipe()) => act(() => result.current.mutations.handleDuplicate(r));
  return { result, keys, toasts, duplicate };
}

test('Duplicate clicked again after a timeout sends the same key; after a success, a new one', async () => {
  const { keys, duplicate } = setup({ outcomes: [timeout(), copyOf('c1'), copyOf('c2')] });
  await duplicate();
  await duplicate();
  await duplicate();
  assert.equal(keys[1], keys[0]);
  assert.notEqual(keys[2], keys[1]);
});

test('two recipes keep separate keys, and an edited recipe gets a new one', async () => {
  const { keys, duplicate } = setup({ outcomes: Array.from({ length: 4 }, timeout) });
  await duplicate();
  await duplicate(recipe({ id: 'r2' })); // the same content, another recipe
  await duplicate();
  await duplicate(recipe({ title: 'Stew' }));
  assert.notEqual(keys[1], keys[0]);
  assert.equal(keys[2], keys[0], 'the other recipe did not displace it');
  assert.notEqual(keys[3], keys[0]);
});

test('a repeated copy that a reload already listed is not listed twice', async () => {
  const listed = copyOf('c1').recipe;
  const { result, duplicate } = setup({ outcomes: [copyOf('c1')], initial: [recipe(), listed] });
  await duplicate();
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['c1', 'r1']);
});

test('when the earlier copy was saved and deleted since (404), a new copy is made', async () => {
  const { keys, toasts, duplicate } = setup({
    outcomes: [timeout(), new ApiError('Recipe not found.', 404), copyOf('c2')],
  });
  await duplicate();
  await duplicate();
  assert.equal(keys[1], keys[0]);
  assert.notEqual(keys[2], keys[1]);
  assert.equal(toasts.at(-1), 'Copy saved as "Soup (Copy)".');
});

test('when a new recipe was saved by an earlier try and deleted since (404), Save makes it again', async () => {
  const saved = { recipe: recipe({ id: 'n2', title: 'New' }), etag: '"n"' };
  const { result, keys, toasts } = setup({
    outcomes: [timeout(), new ApiError('Recipe not found.', 404), saved],
  });
  let closed = 0;
  const save = () => result.current.mutations.handleSave({ title: 'New' }, null, () => (closed += 1));
  await act(() => assert.rejects(save()));
  await act(save);
  assert.equal(keys[1], keys[0]);
  assert.notEqual(keys[2], keys[1]);
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['n2', 'r1']);
  assert.deepEqual(toasts, ['Recipe saved']);
  assert.equal(closed, 1);
});

test('a repeated new recipe that a reload already listed is not listed twice', async () => {
  const listed = recipe({ id: 'n1', title: 'New' });
  const { result } = setup({ outcomes: [{ recipe: listed, etag: '"n"' }], initial: [recipe(), listed] });
  await act(() => result.current.mutations.handleSave({ title: 'New' }, null, () => undefined));
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['n1', 'r1']);
});

test('delete-all forgets the keys of unfinished duplicates and new recipes', async () => {
  const { result, keys, duplicate } = setup({ outcomes: Array.from({ length: 4 }, timeout) });
  const saveNew = () =>
    act(() => assert.rejects(result.current.mutations.handleSave({ title: 'New' }, null, () => undefined)));
  await duplicate();
  await saveNew();
  act(() => result.current.mutations.forgetSubmissions());
  await duplicate();
  await saveNew();
  assert.equal(new Set(keys).size, 4);
});

test('a recipe is listed as quick-updating for exactly as long as its update runs', async () => {
  let finish;
  const { result } = setup({ updateRecipe: () => new Promise((resolve) => (finish = resolve)) });
  const updating = () => [...result.current.mutations.quickUpdatingIds];
  assert.deepEqual(updating(), []);
  let done;
  act(() => {
    done = result.current.mutations.handleRate(recipe(), 5);
  });
  assert.deepEqual(updating(), ['r1']);
  await act(async () => {
    finish({ recipe: recipe({ rating: 5 }), etag: '"2"' });
    await done;
  });
  assert.deepEqual(updating(), []);
});
