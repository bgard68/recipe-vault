// useRecipeMutations and useRecipeSave in a DOM: saving state, the 412 paths and the version map.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeMutations, DELETE_CHANGED_PROMPT } from '../src/hooks/useRecipeMutations.ts';
import { CHANGED_ELSEWHERE_MESSAGE, DELETED_ELSEWHERE_MESSAGE } from '../src/hooks/recipeMutationContext.ts';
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

const conflict = (etag = '"v9"') => new ApiError('The recipe was changed.', 412, { etag });

/** A recording fake of the API the hooks call. Each method takes its next result from a queue. */
function fakeApi(script = {}) {
  const calls = [];
  const next = (name, args) => {
    calls.push({ name, args });
    const queue = script[name] ?? [];
    const step = queue.length > 1 ? queue.shift() : queue[0];
    if (step === undefined) throw new Error(`unexpected ${name}`);
    return typeof step === 'function' ? step(...args) : step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
  };
  return {
    calls,
    api: {
      createRecipe: (...a) => next('createRecipe', a),
      updateRecipe: (...a) => next('updateRecipe', a),
      deleteRecipe: (...a) => next('deleteRecipe', a),
      getRecipe: (...a) => next('getRecipe', a),
    },
  };
}

function setup({
  api,
  initial = [recipe()],
  versions = new RecipeVersions(),
  confirm = () => true,
  initialSelected = null,
} = {}) {
  const toasts = [];
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState(initial);
    const [selected, setSelectedRecipe] = useState(initialSelected);
    const mutations = useRecipeMutations({
      storageMode: 'api',
      captureSession: () => () => true,
      notify: (m) => toasts.push(m),
      recipes,
      setRecipes,
      setSelectedRecipe,
      selectedRecipe: selected,
      versions,
      api,
      confirm,
    });
    return { recipes, selected, mutations };
  });
  return { result, toasts, versions };
}

test('a successful edit sends If-Match, records the new version, clears saving and closes', async () => {
  const versions = new RecipeVersions();
  versions.set('r1', '"v1"');
  const { api, calls } = fakeApi({ updateRecipe: [{ recipe: recipe({ title: 'New' }), etag: '"v2"' }] });
  const { result, toasts } = setup({ api, versions });
  let closed = 0;
  await act(() => result.current.mutations.handleSave(input({ title: 'New' }), recipe(), () => (closed += 1)));
  assert.equal(calls[0].args[4], '"v1"', 'the known version went in If-Match');
  assert.equal(versions.get('r1'), '"v2"');
  assert.equal(result.current.recipes[0].title, 'New');
  assert.equal(result.current.mutations.saving, false);
  assert.equal(closed, 1);
  assert.deepEqual(toasts, ['Recipe updated']);
});

test('with no known version the edit is sent without If-Match', async () => {
  const { api, calls } = fakeApi({ updateRecipe: [{ recipe: recipe(), etag: null }] });
  const { result } = setup({ api });
  await act(() => result.current.mutations.handleSave(input(), recipe(), () => undefined));
  assert.equal(calls[0].args[4], undefined);
});

test('a failed save rejects to the form, clears saving and leaves the form open', async () => {
  const { api } = fakeApi({ updateRecipe: [new ApiError('Server exploded', 500)] });
  const { result } = setup({ api });
  let closed = 0;
  await act(async () => {
    await assert.rejects(result.current.mutations.handleSave(input(), recipe(), () => (closed += 1)), /Server exploded/);
  });
  assert.equal(result.current.mutations.saving, false);
  assert.equal(closed, 0);
});

test('a new recipe is added and its version recorded', async () => {
  const { api } = fakeApi({ createRecipe: [{ recipe: recipe({ id: 'r2', title: 'Pie' }), etag: '"n1"' }] });
  const { result, versions } = setup({ api });
  await act(() => result.current.mutations.handleSave(input({ title: 'Pie' }), null, () => undefined));
  assert.equal(result.current.recipes[0].id, 'r2');
  assert.equal(versions.get('r2'), '"n1"');
  assert.equal(result.current.mutations.saving, false);
});

test('412 on save opens the conflict, keeps the form open and ends saving', async () => {
  const { api } = fakeApi({ updateRecipe: [conflict('"v9"')] });
  const { result } = setup({ api });
  let closed = 0;
  await act(() => result.current.mutations.handleSave(input({ title: 'Mine' }), recipe(), () => (closed += 1)));
  assert.equal(result.current.mutations.saving, false);
  assert.equal(closed, 0);
  assert.equal(result.current.mutations.conflict.currentEtag, '"v9"');
  assert.equal(result.current.mutations.conflict.input.title, 'Mine');
});

test('"Keep my changes" resends my edits with If-Match set to the version from the 412', async () => {
  const { api, calls } = fakeApi({
    updateRecipe: [conflict('"v9"'), { recipe: recipe({ title: 'Mine' }), etag: '"v10"' }],
  });
  const { result, versions } = setup({ api });
  let closed = 0;
  await act(() => result.current.mutations.handleSave(input({ title: 'Mine' }), recipe(), () => (closed += 1)));
  await act(() => result.current.mutations.keepMyChanges());
  const resend = calls.filter((c) => c.name === 'updateRecipe')[1];
  assert.equal(resend.args[1].title, 'Mine');
  assert.equal(resend.args[4], '"v9"');
  assert.equal(versions.get('r1'), '"v10"');
  assert.equal(result.current.mutations.conflict, null);
  assert.equal(closed, 1);
});

test('"Load their version" fetches the recipe, replaces it in the list and closes the form', async () => {
  const theirs = recipe({ title: 'Theirs' });
  const { api } = fakeApi({ updateRecipe: [conflict('"v9"')], getRecipe: [{ recipe: theirs, etag: '"v9"' }] });
  const { result, versions } = setup({ api });
  let closed = 0;
  await act(() => result.current.mutations.handleSave(input({ title: 'Mine' }), recipe(), () => (closed += 1)));
  await act(() => result.current.mutations.loadTheirVersion());
  assert.equal(result.current.recipes[0].title, 'Theirs');
  assert.equal(versions.get('r1'), '"v9"');
  assert.equal(result.current.mutations.conflict, null);
  assert.equal(closed, 1);
});

test('412 on a favorite toggle reloads the recipe and says so, without re-applying', async () => {
  const versions = new RecipeVersions();
  versions.set('r1', '"v1"');
  const theirs = recipe({ title: 'Renamed elsewhere', favorite: false });
  const { api, calls } = fakeApi({ updateRecipe: [conflict()], getRecipe: [{ recipe: theirs, etag: '"v5"' }] });
  const { result, toasts } = setup({ api, versions });
  await act(() => result.current.mutations.handleToggleFavorite(recipe()));
  assert.equal(calls.filter((c) => c.name === 'updateRecipe').length, 1, 'not re-applied');
  assert.equal(result.current.recipes[0].title, 'Renamed elsewhere');
  assert.equal(versions.get('r1'), '"v5"');
  assert.deepEqual(toasts, [CHANGED_ELSEWHERE_MESSAGE]);
});

test('412 on a rating behaves the same way', async () => {
  const { api } = fakeApi({ updateRecipe: [conflict()], getRecipe: [{ recipe: recipe({ rating: 1 }), etag: '"v5"' }] });
  const { result, toasts } = setup({ api });
  await act(() => result.current.mutations.handleRate(recipe(), 5));
  assert.equal(result.current.recipes[0].rating, 1);
  assert.deepEqual(toasts, [CHANGED_ELSEWHERE_MESSAGE]);
});

test('412 on delete asks first; yes deletes with the current version and forgets it', async () => {
  const versions = new RecipeVersions();
  versions.set('r1', '"v1"');
  const asked = [];
  const { api, calls } = fakeApi();
  // Refuses the stale version, accepts the current one.
  api.deleteRecipe = (...a) => {
    calls.push({ name: 'deleteRecipe', args: a });
    return a[2] === '"v1"' ? Promise.reject(conflict('"v7"')) : Promise.resolve();
  };
  const { result, toasts } = setup({ api, versions, confirm: (m) => (asked.push(m), true) });
  await act(() => result.current.mutations.handleDelete(recipe()));
  assert.deepEqual(asked, [DELETE_CHANGED_PROMPT]);
  assert.deepEqual(calls.map((c) => c.args[2]), ['"v1"', '"v7"']);
  assert.equal(result.current.recipes.length, 0);
  assert.equal(versions.get('r1'), undefined);
  assert.deepEqual(toasts, ['Recipe deleted']);
});

test('412 on delete and the user says no: nothing deleted, the latest version shown', async () => {
  const { api, calls } = fakeApi({
    deleteRecipe: [conflict('"v7"')],
    getRecipe: [{ recipe: recipe({ title: 'Kept' }), etag: '"v7"' }],
  });
  const { result, toasts } = setup({ api, confirm: () => false });
  await act(() => result.current.mutations.handleDelete(recipe()));
  assert.equal(calls.filter((c) => c.name === 'deleteRecipe').length, 1);
  assert.equal(result.current.recipes[0].title, 'Kept');
  // They decided against it, so nothing asks them to try again.
  assert.deepEqual(toasts, ['This recipe was changed elsewhere. The latest version is shown now.']);
});

test('favorite and rating on one recipe never overlap: the second click is ignored while the first is in flight', async () => {
  const versions = new RecipeVersions();
  versions.set('r1', '"v1"');
  let finish;
  const { api, calls } = fakeApi({
    updateRecipe: [() => new Promise((resolve) => (finish = resolve))],
  });
  const { result } = setup({ api, versions });
  let favorite;
  act(() => {
    favorite = result.current.mutations.handleToggleFavorite(recipe());
  });
  // Sent with the same If-Match while the favorite is in flight, the rating would be refused
  // by the user's own favorite change and reported as "changed elsewhere".
  await act(() => result.current.mutations.handleRate(recipe(), 5));
  assert.equal(calls.filter((c) => c.name === 'updateRecipe').length, 1);
  await act(async () => {
    finish({ recipe: recipe({ favorite: true }), etag: '"v2"' });
    await favorite;
  });
  assert.equal(versions.get('r1'), '"v2"', 'the next quick change will carry the new version');
});

test('the edit is conditional on the version the form opened with, not a later reload', async () => {
  const versions = new RecipeVersions();
  versions.set('r1', '"opened"');
  const { api, calls } = fakeApi({ updateRecipe: [conflict('"reloaded"')] });
  const { result } = setup({ api, versions });
  act(() => result.current.mutations.startEditing(recipe()));
  versions.set('r1', '"reloaded"'); // a list reload while the form is open
  await act(() => result.current.mutations.handleSave(input({ title: 'Stale' }), recipe(), () => undefined));
  assert.equal(calls[0].args[4], '"opened"');
  assert.ok(result.current.mutations.conflict, 'the stale form gets the conflict dialog');
});

test('"Keep my changes" when the recipe was deleted meanwhile: removed, dialog and form closed', async () => {
  const { api } = fakeApi({ updateRecipe: [conflict(null)], getRecipe: [new ApiError('Recipe not found.', 404)] });
  const { result, toasts } = setup({ api });
  let closed = 0;
  await act(() => result.current.mutations.handleSave(input(), recipe(), () => (closed += 1)));
  await act(() => result.current.mutations.keepMyChanges());
  assert.equal(result.current.mutations.conflict, null);
  assert.equal(result.current.recipes.length, 0);
  assert.equal(closed, 1);
  assert.deepEqual(toasts, [DELETED_ELSEWHERE_MESSAGE]);
});

test('delete "yes" after a 412 without ETag when the recipe is already gone: removed, told so', async () => {
  const { api, calls } = fakeApi({
    deleteRecipe: [conflict(null)],
    getRecipe: [new ApiError('Recipe not found.', 404)],
  });
  const { result, toasts } = setup({ api });
  await act(() => result.current.mutations.handleDelete(recipe()));
  assert.equal(calls.filter((c) => c.name === 'deleteRecipe').length, 1);
  assert.equal(result.current.recipes.length, 0);
  assert.deepEqual(toasts, [DELETED_ELSEWHERE_MESSAGE]);
});

test('duplicate records the copy\'s version', async () => {
  const { api } = fakeApi({ createRecipe: [{ recipe: recipe({ id: 'copy' }), etag: '"c1"' }] });
  const { result, versions } = setup({ api });
  await act(() => result.current.mutations.handleDuplicate(recipe()));
  await waitFor(() => assert.equal(versions.get('copy'), '"c1"'));
});

test('404 on a rating: the recipe was deleted elsewhere, so it is removed and the user told so', async () => {
  const { api } = fakeApi({ updateRecipe: [new ApiError('Recipe not found.', 404)] });
  const { result, toasts } = setup({ api, initialSelected: recipe() });
  await act(() => result.current.mutations.handleRate(recipe(), 5));
  assert.equal(result.current.recipes.length, 0);
  assert.equal(result.current.selected, null);
  assert.deepEqual(toasts, [DELETED_ELSEWHERE_MESSAGE]);
});

test('404 on a favorite toggle behaves the same way', async () => {
  const { api } = fakeApi({ updateRecipe: [new ApiError('Recipe not found.', 404)] });
  const { result, toasts } = setup({ api });
  await act(() => result.current.mutations.handleToggleFavorite(recipe()));
  assert.equal(result.current.recipes.length, 0);
  assert.deepEqual(toasts, [DELETED_ELSEWHERE_MESSAGE]);
});

test('delete answered 404 (deleted elsewhere): removed and told so, never "Recipe deleted" or an error', async () => {
  const { api } = fakeApi({ deleteRecipe: [new ApiError('Recipe not found.', 404)] });
  const { result, toasts } = setup({ api, initialSelected: recipe() });
  await act(() => result.current.mutations.handleDelete(recipe()));
  assert.equal(result.current.recipes.length, 0);
  assert.equal(result.current.selected, null);
  assert.deepEqual(toasts, [DELETED_ELSEWHERE_MESSAGE]);
});

test('delete "yes" after a 412 whose resend is answered 404: removed and told it was deleted elsewhere', async () => {
  const { api } = fakeApi({ deleteRecipe: [conflict('"v9"'), new ApiError('Recipe not found.', 404)] });
  const { result, toasts } = setup({ api });
  await act(() => result.current.mutations.handleDelete(recipe()));
  assert.equal(result.current.recipes.length, 0);
  assert.deepEqual(toasts, [DELETED_ELSEWHERE_MESSAGE]);
});

test('a finished duplicate leaves the original open, so the next edit is not made to the copy', async () => {
  const { api } = fakeApi({ createRecipe: [{ recipe: recipe({ id: 'copy' }), etag: '"c1"' }] });
  const { result } = setup({ api, initialSelected: recipe() });
  await act(() => result.current.mutations.handleDuplicate(recipe()));
  assert.equal(result.current.selected?.id, 'r1');
});

test('a finished duplicate does not cover another recipe opened meanwhile, but is added and announced', async () => {
  const other = recipe({ id: 'r2', title: 'Stew' });
  const { api } = fakeApi({ createRecipe: [{ recipe: recipe({ id: 'copy' }), etag: '"c1"' }] });
  const { result, toasts } = setup({ api, initial: [recipe(), other], initialSelected: other });
  await act(() => result.current.mutations.handleDuplicate(recipe()));
  assert.equal(result.current.selected?.id, 'r2');
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['copy', 'r1', 'r2']);
  assert.deepEqual(toasts, ['Copy saved as "Soup (Copy)".']);
});

test('duplicate leaves out a stored http link, keeps an https one, and says so', async () => {
  const { api, calls } = fakeApi({ createRecipe: [{ recipe: recipe({ id: 'copy' }), etag: '"c1"' }] });
  const { result, toasts } = setup({ api });
  const old = recipe({ imageUrl: 'http://example.com/soup.jpg', sourceUrl: 'https://example.com/soup' });
  await act(() => result.current.mutations.handleDuplicate(old));
  const sent = calls.find((c) => c.name === 'createRecipe').args[0];
  assert.equal('imageUrl' in sent, false);
  assert.equal(sent.sourceUrl, 'https://example.com/soup');
  assert.deepEqual(toasts, ['Copy saved as "Soup (Copy)". 1 http link was left out (links must be https).']);
});

test('a finished duplicate does not reopen a detail dialog the user closed meanwhile', async () => {
  const { api } = fakeApi({ createRecipe: [{ recipe: recipe({ id: 'copy' }), etag: '"c1"' }] });
  const { result } = setup({ api });
  await act(() => result.current.mutations.handleDuplicate(recipe()));
  assert.equal(result.current.selected, null);
});

// "Delete all my recipes" waits on this flag, so it must be render-visible state, true for the
// whole request and false again however the duplicate ends.
for (const [outcome, result] of [
  ['succeeds', { recipe: recipe({ id: 'copy' }), etag: '"c1"' }],
  ['fails', new ApiError('Storage is unavailable.', 500)],
]) {
  test(`duplicating is true while a duplicate is in flight, and false once it ${outcome}`, async () => {
    let finish;
    const gate = new Promise((resolve) => (finish = resolve));
    const { api } = fakeApi({
      createRecipe: [() => gate.then(() => (result instanceof Error ? Promise.reject(result) : result))],
    });
    const errors = [];
    const originalError = console.error;
    console.error = (...args) => errors.push(args);
    try {
      const { result: hook } = setup({ api });
      assert.equal(hook.current.mutations.duplicating, false);
      let pending;
      act(() => {
        pending = hook.current.mutations.handleDuplicate(recipe());
      });
      await waitFor(() => assert.equal(hook.current.mutations.duplicating, true));
      finish();
      await act(() => pending);
      assert.equal(hook.current.mutations.duplicating, false);
    } finally {
      console.error = originalError;
    }
    assert.equal(errors.length, result instanceof Error ? 1 : 0, 'only a failure is logged');
  });
}
