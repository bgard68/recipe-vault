// useRecipes' refreshRecipes: it reads the list again while the user goes on working, so it may only
// add what is new, and nothing at all once something else has taken its place.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useRecipes } from '../src/hooks/useRecipes.ts';
import { ApiError } from '../src/utils/errors.ts';

const realConsoleError = console.error;
beforeEach(() => (console.error = () => undefined)); // The failures scripted here are logged by design.
afterEach(() => {
  cleanup();
  console.error = realConsoleError;
});

const r = (id, title = id) => ({ id, title });
const answer = (...recipes) => ({
  storage: 'cosmos',
  recipes,
  etags: new Map(recipes.map(({ id, title }) => [id, `"${title}"`])),
});

/** A list of soup and bread, and a refresh of it that waits for `finish` or `fail`. */
async function refreshing() {
  const loads = [];
  const events = [];
  let generation = 0;
  const props = {
    authReady: true,
    session: { userId: 'u1', storage: 'cosmos' },
    setStorageMode: () => undefined,
    expireSession: () => events.push('expired'),
    captureSession: () => {
      const mine = generation;
      return () => mine === generation;
    },
    // Ignores the abort and answers anyway, the worst case.
    load: () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
  };
  const { result } = renderHook(() => useRecipes(props));
  await act(async () => loads[0].resolve(answer(r('soup'), r('bread'))));
  let outcome;
  act(() => void result.current.refreshRecipes().then((o) => (outcome = o)));
  assert.equal(loads.length, 2);
  return {
    result,
    events,
    loads,
    ids: () => result.current.recipes.map(({ id }) => id),
    endSession: () => (generation += 1),
    finish: async (...recipes) => {
      await act(async () => loads[1].resolve(answer(...recipes)));
      return outcome;
    },
    fail: async (error) => {
      await act(async () => loads[1].reject(error));
      return outcome;
    },
  };
}

test('it adds what is new with its version, and the list stays on screen meanwhile', async () => {
  const t = await refreshing();
  assert.equal(t.result.current.loading, false);
  assert.deepEqual(t.ids(), ['soup', 'bread']);
  assert.equal(await t.finish(r('pie'), r('soup'), r('bread')), 'done');
  assert.deepEqual(t.ids(), ['soup', 'bread', 'pie']);
  assert.equal(t.result.current.versions.get('pie'), '"pie"');
});

test('it leaves a recipe saved meanwhile, and its version, as they are', async () => {
  const t = await refreshing();
  act(() => {
    t.result.current.setRecipes((list) => list.map((x) => (x.id === 'soup' ? r('soup', 'new soup') : x)));
    t.result.current.versions.set('soup', '"new"');
  });
  await t.finish(r('soup', 'old soup'), r('bread'));
  assert.equal(t.result.current.recipes[0].title, 'new soup');
  assert.equal(t.result.current.versions.get('soup'), '"new"');
});

test('it does not bring back a recipe deleted meanwhile, also one that was added meanwhile', async () => {
  const t = await refreshing();
  act(() => t.result.current.setRecipes((list) => [r('copy'), ...list]));
  act(() => t.result.current.setRecipes((list) => list.filter(({ id }) => id === 'bread')));
  assert.equal(await t.finish(r('soup'), r('bread'), r('copy')), 'done');
  assert.deepEqual(t.ids(), ['bread']);
});

test('after all recipes were deleted, or the session ended, its answer is dropped', async () => {
  for (const [name, stop] of [
    ['delete-all', (t) => (t.result.current.cancelLoad(), t.result.current.setRecipes([]))],
    ['the end of the session', (t) => (t.endSession(), t.result.current.clearRecipes())],
  ]) {
    const t = await refreshing();
    act(() => void stop(t));
    assert.equal(await t.finish(r('soup'), r('pie')), 'dropped', name);
    assert.deepEqual(t.ids(), [], name);
    assert.equal(t.result.current.versions.get('pie'), undefined, name);
  }
});

test('a full load takes its place, and it does not start beside one', async () => {
  const t = await refreshing();
  act(() => void t.result.current.fetchUserRecipes('cosmos'));
  assert.equal(await t.result.current.refreshRecipes(), 'dropped');
  assert.equal(t.loads.length, 3);
  assert.equal(await t.finish(r('old')), 'dropped');
  await act(async () => t.loads[2].resolve(answer(r('newest'))));
  assert.deepEqual(t.ids(), ['newest']);
  assert.equal(t.result.current.loading, false);
});

test('a failure, a 401 included, changes nothing on screen and does not end the session', async () => {
  for (const error of [new Error('Down.'), new ApiError('Unauthorized', 401)]) {
    const t = await refreshing();
    assert.equal(await t.fail(error), 'failed');
    assert.deepEqual(t.ids(), ['soup', 'bread']);
    assert.equal(t.result.current.loadError, null);
    assert.deepEqual(t.events, []);
  }
});
