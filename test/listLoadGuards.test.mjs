// The hooks behind the list-load rules: a load cancelled by delete-all, delete-all refusing to run
// during a load, the longer Retry-After an import may wait out, and a toast that stays long enough
// to read.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { fetchWithRetry } from '../src/api/fetchWithRetry.ts';
import { IMPORT_MAX_RETRY_AFTER_MS, importRecipesRequest } from '../src/api/recipeRequests.ts';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { useRecipes } from '../src/hooks/useRecipes.ts';
import { useToast } from '../src/hooks/useToast.ts';

afterEach(cleanup);

const noop = () => undefined;
const always = () => () => true;
const SESSION = { userId: 'u1', displayName: 'A', storage: 'cosmos' };

test('cancelLoad stops the load, ends loading, and a late answer changes nothing', async () => {
  let finish;
  let signal;
  // Ignores the abort and answers anyway, the worst case.
  const load = (_mode, s) => {
    signal = s;
    return new Promise((resolve) => (finish = resolve));
  };
  const { result } = renderHook(() =>
    useRecipes({
      authReady: true,
      session: SESSION,
      setStorageMode: noop,
      setAlertMessage: noop,
      changeSession: noop,
      captureSession: always,
      load,
    })
  );
  assert.equal(result.current.loading, true);
  act(() => result.current.cancelLoad());
  assert.equal(signal.aborted, true);
  assert.equal(result.current.loading, false);

  await act(async () => finish({ storage: 'cosmos', recipes: [{ id: 'old' }], etags: new Map([['old', '"1"']]) }));
  assert.deepEqual(result.current.recipes, []);
  assert.equal(result.current.versions.size, 0);
  assert.equal(result.current.loading, false);
});

test('cancelLoad also clears the error of an earlier failed load', async (t) => {
  t.mock.method(console, 'error', noop);
  const load = () => Promise.reject(new Error('Down.'));
  const { result } = renderHook(() =>
    useRecipes({
      authReady: true,
      session: SESSION,
      setStorageMode: noop,
      setAlertMessage: noop,
      changeSession: noop,
      captureSession: always,
      load,
    })
  );
  await act(async () => undefined);
  assert.equal(result.current.loadError, 'Down.');
  act(() => result.current.cancelLoad());
  assert.equal(result.current.loadError, null);
});

/** useDeleteAllData with a fake delete; `events` records the order of what it does. */
function renderDeleteAll({ listLoading = false, sessionCurrent = true, fails = false } = {}) {
  const events = [];
  const { result } = renderHook(() =>
    useDeleteAllData({
      storageMode: 'cosmos',
      captureSession: () => () => sessionCurrent,
      notify: () => events.push('notify'),
      setRecipes: () => events.push('empty list'),
      setSelectedRecipe: noop,
      versions: new RecipeVersions(),
      reloadRecipes: noop,
      writesInFlight: false,
      listLoading,
      onDeleted: () => events.push('onDeleted'),
      deleteAll: async () => {
        events.push('delete');
        if (fails) throw new Error('Stopped.');
        return { deletedCount: 1 };
      },
    })
  );
  return { result, events };
}

test('delete-all sends nothing while the list is loading, even from a caller that skips the dialog', async () => {
  const { result, events } = renderDeleteAll({ listLoading: true });
  await act(() => result.current.handleDeleteAll('DELETE', ['recipes']));
  assert.deepEqual(events, []);
  assert.equal(result.current.waitingForLoad, true);
});

test('delete-all cancels the running load before it empties the list, and only when it succeeded', async (t) => {
  t.mock.method(console, 'error', noop);
  const done = renderDeleteAll();
  await act(() => done.result.current.handleDeleteAll('DELETE', ['recipes']));
  assert.deepEqual(done.events, ['delete', 'onDeleted', 'empty list', 'notify']);

  for (const options of [{ fails: true }, { sessionCurrent: false }]) {
    const { result, events } = renderDeleteAll(options);
    await act(() => result.current.handleDeleteAll('DELETE', ['recipes']));
    assert.deepEqual(events, ['delete'], JSON.stringify(options));
  }
});

test('an import waits out a whole rate-limit window; longer than that it still gives up', async () => {
  const { url, init, options } = importRecipesRequest('', [], 'k'.repeat(16));
  assert.equal(options.maxRetryAfterMs, IMPORT_MAX_RETRY_AFTER_MS);
  for (const [seconds, status, waits] of [[60, 201, [60_000]], [61, 429, []]]) {
    const slept = [];
    let calls = 0;
    const response = await fetchWithRetry(url, init, options, {
      fetch: async () =>
        ++calls === 1
          ? new Response('', { status: 429, headers: { 'Retry-After': String(seconds) } })
          : new Response('', { status: 201 }),
      sleep: async (ms) => void slept.push(ms),
    });
    assert.equal(response.status, status);
    assert.deepEqual(slept, waits);
  }
});

test('a long message stays on screen longer than a short one', (t) => {
  const delays = [];
  t.mock.method(window, 'setTimeout', (_callback, ms) => delays.push(ms));
  const { result } = renderHook(() => useToast());
  act(() => result.current.showToast('Recipe saved'));
  act(() => result.current.showToast('x'.repeat(200)));
  assert.equal(delays[0], 3200);
  assert.ok(delays[1] >= 10_000, `${delays[1]} ms for 200 characters`);
});

test('an older message\'s timer never removes a newer message, even one with the same text, nor outlives the app', (t) => {
  /** Timers not cleared, by id; the test runs them itself. */
  const timers = new Map();
  let lastId = 0;
  t.mock.method(window, 'setTimeout', (callback) => {
    timers.set(++lastId, callback);
    return lastId;
  });
  t.mock.method(window, 'clearTimeout', (id) => void timers.delete(id));
  const { result, unmount } = renderHook(() => useToast());

  act(() => result.current.showToast('Recipe saved'));
  act(() => result.current.showToast('Recipe saved'));
  assert.deepEqual([...timers.keys()], [2], 'only the newer message is timed');
  act(() => timers.get(2)());
  assert.equal(result.current.toast, null);

  act(() => result.current.showToast('Recipe deleted'));
  assert.deepEqual([...timers.keys()].at(-1), 3);
  unmount();
  assert.equal(timers.has(3), false);
});
