// useRecipeMutations: what a delete tells the Undo bar, and putting a recipe back on screen.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError } from '../src/utils/errors.ts';
import { hasUnansweredWrite } from '../src/utils/writesInFlight.ts';

const SOUP = { id: 'r1', userId: 'u1', title: 'Soup', tags: [], ingredients: [], steps: [] };
const PIE = { ...SOUP, id: 'r2', title: 'Pie' };
const DELETED = { deletedId: 'd1', recipeId: 'r1' };

const realError = console.error;
let logged;
beforeEach(() => {
  logged = [];
  console.error = (...args) => logged.push(args);
  setCurrentSession({ userId: 'u1', provider: 'entra-external-id', storage: 'cosmos' });
});
afterEach(() => {
  cleanup();
  console.error = realError;
  setCurrentSession(null);
});

function setup(api, initial = [SOUP, PIE]) {
  const session = { current: true };
  const events = [];
  const versions = new RecipeVersions();
  versions.set('r1', '"v1"');
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState(initial);
    const [selectedRecipe, setSelectedRecipe] = useState(null);
    const mutations = useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => () => session.current,
      notify: (message) => events.push(message),
      recipes,
      setRecipes,
      selectedRecipe,
      setSelectedRecipe,
      versions,
      api,
      confirm: () => true,
      onDeleted: (deleted) => events.push({ deleted, version: versions.get('r1') }),
    });
    return { recipes, mutations };
  });
  return { result, events, versions, session, ids: () => result.current.recipes.map(({ id }) => id) };
}

/** A promise that the test settles. */
function held() {
  let settle;
  const promise = new Promise((resolve, reject) => (settle = { resolve, reject }));
  return { promise, ...settle };
}

test('a delete says what can undo it, with the title, once the recipe is off the list', async () => {
  const { result, events } = setup({ deleteRecipe: async () => DELETED });
  await act(() => result.current.mutations.handleDelete(SOUP));
  assert.deepEqual(events, ['Recipe deleted', { deleted: { ...DELETED, title: 'Soup' }, version: undefined }]);
});

test('so does a delete that was asked about again after a 412', async () => {
  const answers = [Promise.reject(new ApiError('Changed.', 412, { etag: '"v2"' })), Promise.resolve(DELETED)];
  const { result, events } = setup({ deleteRecipe: () => answers.shift() });
  await act(() => result.current.mutations.handleDelete(SOUP));
  assert.equal(events[1].deleted.deletedId, 'd1');
});

test('without a deletedId, and for a recipe deleted elsewhere, there is nothing to undo', async () => {
  const plain = setup({ deleteRecipe: async () => undefined });
  await act(() => plain.result.current.mutations.handleDelete(SOUP));
  assert.deepEqual(plain.events, ['Recipe deleted']);
  const gone = setup({ deleteRecipe: async () => Promise.reject(new ApiError('Recipe not found.', 404)) });
  await act(() => gone.result.current.mutations.handleDelete(SOUP));
  assert.deepEqual(gone.events, ['This recipe was deleted elsewhere.']);
});

test('a delete answered after the session ended tells nobody', async () => {
  const answer = held();
  const { result, events, session } = setup({ deleteRecipe: () => answer.promise });
  await act(async () => {
    const deleting = result.current.mutations.handleDelete(SOUP);
    session.current = false;
    answer.resolve(DELETED);
    await deleting;
  });
  assert.deepEqual(events, []);
});

test('a restored recipe is first in the list, once, with its version, and nothing is said here', async () => {
  const restored = { recipe: SOUP, etag: '"v9"', newId: false };
  const calls = [];
  const { result, events, versions, ids } = setup({
    restoreDeletedRecipe: async (...args) => (calls.push(args), restored),
  }, [PIE, SOUP]);
  let answer;
  await act(async () => (answer = await result.current.mutations.handleRestore(DELETED)));
  assert.equal(answer, restored);
  assert.deepEqual(calls, [[DELETED, 'cosmos']]);
  assert.deepEqual(ids(), ['r1', 'r2']);
  assert.equal(versions.get('r1'), '"v9"');
  assert.deepEqual(events, []);
});

test('while it runs, a refresh leaves the recipe alone and Delete My Data waits', async () => {
  const answer = held();
  const { result } = setup({ restoreDeletedRecipe: () => answer.promise });
  await act(async () => {
    const restoring = result.current.mutations.handleRestore(DELETED);
    const watch = result.current.mutations.changes.watch();
    assert.deepEqual([...watch.ids], ['r1']);
    watch.stop();
    assert.equal(hasUnansweredWrite('u1'), true);
    answer.resolve({ recipe: SOUP, etag: null, newId: false });
    await restoring;
  });
  assert.equal(hasUnansweredWrite('u1'), false);
  const after = result.current.mutations.changes.watch();
  assert.equal(after.ids.size, 0);
  after.stop();
});

test('a failed restore rejects to the one who asked, changes nothing and ends', async () => {
  const error = new ApiError('Not there.', 404);
  const { result, versions, ids } = setup({ restoreDeletedRecipe: async () => Promise.reject(error) }, [PIE]);
  await act(() => assert.rejects(result.current.mutations.handleRestore(DELETED), error));
  assert.deepEqual(ids(), ['r2']);
  assert.equal(versions.get('r1'), '"v1"');
  assert.equal(hasUnansweredWrite('u1'), false);
});

for (const [name, settle] of [
  ['answered', (answer) => answer.resolve({ recipe: SOUP, etag: '"v9"', newId: false })],
  ['refused', (answer) => answer.reject(new ApiError('No.', 500))],
]) {
  test(`a restore ${name} after the session ended is null, and the next person sees nothing of it`, async () => {
    const answer = held();
    const { result, versions, ids, session } = setup({ restoreDeletedRecipe: () => answer.promise }, [PIE]);
    await act(async () => {
      const restoring = result.current.mutations.handleRestore(DELETED);
      session.current = false;
      settle(answer);
      assert.equal(await restoring, null);
    });
    assert.deepEqual(ids(), ['r2']);
    assert.equal(versions.get('r1'), '"v1"');
    assert.equal(logged.length, name === 'refused' ? 1 : 0);
  });
}
