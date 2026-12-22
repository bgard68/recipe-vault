// Duplicate leaves the original open. When it opened the copy instead, people edited the wrong
// recipe. The message says the original is open only if it is when the save ends.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useDuplicateRecipe } from '../src/hooks/useDuplicateRecipe.ts';
import { RequestTimeoutError } from '../src/utils/errors.ts';

const originalError = console.error;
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
const PIE = recipe({ id: 'pie', title: 'Pie' });
const SAVED = 'Copy saved as "Soup (Copy)".';
const STILL_OPEN = `${SAVED} You're still viewing the original.`;

/** Runs the hook with `original` open. Each save is held until `finishSave`. */
function setup(original = recipe()) {
  const toasts = [];
  const sent = [];
  const keys = [];
  let answer;
  let fail;
  const api = {
    createRecipe: (input, _mode, getKey) => {
      sent.push(input);
      keys.push(getKey());
      return new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      });
    },
  };
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState([original, PIE]);
    const [selected, setSelectedRecipe] = useState(original);
    const [versions] = useState(() => new RecipeVersions());
    const { handleDuplicate } = useDuplicateRecipe({
      storageMode: 'cosmos',
      captureSession: () => () => true,
      notify: (message) => toasts.push(message),
      recipes,
      setRecipes,
      setSelectedRecipe,
      selectedRecipe: selected,
      versions,
      api,
    });
    return { recipes, setRecipes, selected, setSelectedRecipe, handleDuplicate };
  });
  let done;
  const startSave = () =>
    act(async () => {
      done = result.current.handleDuplicate(original);
    });
  const finishSave = (id = 'copy') =>
    act(async () => {
      answer({ recipe: recipe({ ...sent.at(-1), id }), etag: '"c"' });
      await done;
    });
  const loseAnswer = () =>
    act(async () => {
      fail(new RequestTimeoutError(30_000, null));
      await done;
    });
  return { result, toasts, sent, keys, startSave, finishSave, loseAnswer };
}

test('the original stays open, and the copy is first in the list', async () => {
  const { result, toasts, startSave, finishSave } = setup();
  await startSave();
  await finishSave();
  assert.equal(result.current.selected?.id, 'r1');
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['copy', 'r1', 'pie']);
  assert.deepEqual(toasts, [STILL_OPEN]);
});

for (const [name, opened, expected] of [
  ['was closed', null, SAVED],
  ['gave way to another recipe', PIE, SAVED],
  // A rating replaces the open recipe with a new object: it is still the original.
  ['was rated', recipe({ rating: 5 }), STILL_OPEN],
]) {
  test(`the message is right when the original ${name} during the save`, async () => {
    const { result, toasts, startSave, finishSave } = setup();
    await startSave();
    act(() => result.current.setSelectedRecipe(opened));
    await finishSave();
    assert.deepEqual(toasts, [expected]);
    assert.equal(result.current.selected, opened, 'the copy changes nothing on screen');
  });
}

test('a second copy gets its own title, and the message names it', async () => {
  const { result, toasts, startSave, finishSave } = setup();
  await startSave();
  await finishSave('c1');
  await startSave();
  await finishSave('c2');
  assert.deepEqual(result.current.recipes.map((r) => r.title), ['Soup (Copy 2)', 'Soup (Copy)', 'Soup', 'Pie']);
  assert.deepEqual(toasts, [
    STILL_OPEN,
    'Copy saved as "Soup (Copy 2)". You\'re still viewing the original.',
  ]);
});

test('a copy whose answer was lost is finished by the next press, even once a reload has listed it', async () => {
  console.error = () => undefined; // The timeout is logged by design.
  const { result, sent, keys, startSave, finishSave, loseAnswer } = setup();
  await startSave();
  await loseAnswer();
  act(() => result.current.setRecipes((prev) => [recipe({ id: 'c1', title: 'Soup (Copy)' }), ...prev]));
  await startSave();
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(keys[1], keys[0]);
  await finishSave('c1');
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['c1', 'r1', 'pie']);
  await startSave();
  assert.equal(sent[2].title, 'Soup (Copy 2)', 'that copy is done, so the next press makes a new one');
  await finishSave('c2');
});

test('the copy of a recipe with the longest title is sent with a title the API accepts', async () => {
  const { sent, startSave, finishSave } = setup(recipe({ title: 'n'.repeat(200) }));
  await startSave();
  await finishSave();
  assert.equal(sent[0].title, `${'n'.repeat(193)} (Copy)`);
});
