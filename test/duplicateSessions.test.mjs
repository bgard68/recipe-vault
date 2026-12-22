// What is kept to finish a copy whose answer was lost, its "(Copy N)" and its idempotency key,
// belongs to the user: it is still there after signing in again, and never reaches another user,
// although the sample recipes have the same id in every account. Also the copy's other rules: a
// late one is not shown, "still saving", and never a favorite.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError, RequestTimeoutError, STILL_SAVING_MESSAGE } from '../src/utils/errors.ts';

const realConsoleError = console.error;
beforeEach(() => {
  // The failures scripted here are logged by design; anything else still shows.
  console.error = (...args) => {
    if (!String(args[0]).startsWith('[recipe-vault]')) realConsoleError(...args);
  };
});
afterEach(() => {
  cleanup();
  setCurrentSession(null);
  console.error = realConsoleError;
});

const SAMPLE = {
  id: 'sample-1',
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
};
const FIRST_COPY = { ...SAMPLE, id: 'c1', title: 'Soup (Copy)' };
const timeout = () => new RequestTimeoutError(30_000, null);

/** The mutation hooks, with alice signed in, over an API whose every create the test settles. */
function setup() {
  const calls = [];
  const toasts = [];
  let generation = 0;
  const api = {
    createRecipe: (input, _mode, getKey) =>
      new Promise((answer, fail) => calls.push({ input, key: getKey(), answer, fail })),
  };
  const { result, rerender } = renderHook(() => {
    const [recipes, setRecipes] = useState([SAMPLE]);
    const [versions] = useState(() => new RecipeVersions());
    const mutations = useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => {
        const started = generation;
        return () => started === generation;
      },
      notify: (message) => toasts.push(message),
      recipes,
      setRecipes,
      setSelectedRecipe: () => undefined,
      selectedRecipe: null,
      versions,
      api,
    });
    return { recipes, setRecipes, mutations };
  });
  const list = (...recipes) => act(() => result.current.setRecipes(recipes));
  const changeSession = (userId) => {
    generation += 1;
    setCurrentSession(userId && { userId, provider: 'entra-external-id', storage: 'cosmos' });
    rerender();
  };
  changeSession('alice');
  return {
    toasts,
    listed: () => result.current.recipes.map((r) => r.id),
    list,
    forgetSubmissions: () => act(() => result.current.mutations.forgetSubmissions()),
    /** The session ends, and this user signs in and gets their list. Each step renders, as in the app. */
    signInAgainAs: (userId, ...recipes) => {
      changeSession(null);
      changeSession(userId);
      list(...recipes);
    },
    /** Clicks Duplicate; returns the request it sent and the ways to answer it. */
    duplicate: async (recipe = SAMPLE) => {
      let done;
      const before = calls.length;
      await act(async () => {
        done = result.current.mutations.handleDuplicate(recipe);
      });
      assert.equal(calls.length, before + 1, 'one request was sent');
      const { input, key, answer, fail } = calls.at(-1);
      const settle = (how) =>
        act(async () => {
          how();
          await done;
        });
      return {
        input,
        key,
        succeed: (id) => settle(() => answer({ recipe: { ...SAMPLE, ...input, id }, etag: '"c"' })),
        failWith: (err) => settle(() => fail(err)),
      };
    },
  };
}

test('the same user finishes the copy after signing in again, even once the list shows it', async () => {
  const view = setup();
  const lost = await view.duplicate();
  await lost.failWith(timeout());

  view.signInAgainAs('alice', FIRST_COPY, SAMPLE);
  const again = await view.duplicate();
  assert.equal(again.input.title, 'Soup (Copy)', 'the same copy, not the next number');
  assert.equal(again.key, lost.key);
});

test('a copy saved after the same user signed in again is finished: the next one is a new copy', async () => {
  const view = setup();
  const old = await view.duplicate();
  view.signInAgainAs('alice', SAMPLE);
  await old.succeed('c1');

  view.list(FIRST_COPY, SAMPLE);
  const second = await view.duplicate();
  assert.equal(second.input.title, 'Soup (Copy 2)');
  await second.succeed('c2');

  view.list(SAMPLE); // Both copies were deleted, so the first title is free again.
  const third = await view.duplicate();
  assert.deepEqual(third.input, old.input);
  assert.notEqual(third.key, old.key);
});

test("the next person's first copy of the same sample is a new one, not the last person's unfinished one", async () => {
  const view = setup();
  view.list(FIRST_COPY, SAMPLE);
  const old = await view.duplicate();
  assert.equal(old.input.title, 'Soup (Copy 2)');
  await old.failWith(timeout());

  view.signInAgainAs('bob', SAMPLE);
  assert.equal((await view.duplicate()).input.title, 'Soup (Copy)');
});

test("the next person's copy with the same title gets its own key", async () => {
  const view = setup();
  const old = await view.duplicate();
  await old.failWith(timeout());

  view.signInAgainAs('bob', SAMPLE);
  const mine = await view.duplicate();
  assert.deepEqual(mine.input, old.input);
  assert.notEqual(mine.key, old.key);
});

for (const [how, end] of [
  ['is saved', (copy) => copy.succeed('old')],
  ['turns out deleted (404)', (copy) => copy.failWith(new ApiError('Recipe not found.', 404))],
]) {
  test(`a copy of the last person that ${how} late leaves the next person's unfinished copy as it is`, async () => {
    const view = setup();
    const old = await view.duplicate();
    view.signInAgainAs('bob', SAMPLE);
    const lost = await view.duplicate();
    await lost.failWith(timeout());

    await end(old);
    view.list(FIRST_COPY, SAMPLE); // A reload lists the copy whose answer was lost.
    const again = await view.duplicate();
    assert.equal(again.input.title, 'Soup (Copy)', 'the same copy, not the next number');
    assert.equal(again.key, lost.key);
  });
}

test('a copy saved after the session changed is not added to the next list, and says nothing', async () => {
  const view = setup();
  const old = await view.duplicate();
  view.signInAgainAs('bob', SAMPLE);
  await old.succeed('old');
  assert.deepEqual(view.listed(), ['sample-1']);
  assert.deepEqual(view.toasts, []);
});

test('after delete-all, a copy starts again at "(Copy)"', async () => {
  const view = setup();
  view.list(FIRST_COPY, SAMPLE);
  const old = await view.duplicate();
  assert.equal(old.input.title, 'Soup (Copy 2)');
  await old.failWith(timeout());

  view.forgetSubmissions();
  view.list(SAMPLE); // The samples were restored.
  assert.equal((await view.duplicate()).input.title, 'Soup (Copy)');
});

test('a copy refused because it is still being saved (409) says so, not that it failed', async () => {
  const view = setup();
  const copy = await view.duplicate();
  await copy.failWith(new ApiError('A request with this key is still running.', 409));
  assert.deepEqual(view.toasts, [STILL_SAVING_MESSAGE]);
  assert.deepEqual(view.listed(), ['sample-1']);
});

test('the copy of a favorite is not a favorite', async () => {
  const view = setup();
  const copy = await view.duplicate({ ...SAMPLE, favorite: true });
  assert.equal(copy.input.favorite, false);
});
