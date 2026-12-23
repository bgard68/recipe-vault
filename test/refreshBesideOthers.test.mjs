// useRefreshRecipes beside the other things that read or change the list: the meal plan's own quiet
// read, a full load, recipes imported or restored meanwhile, and the end of the session.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { useRecipes } from '../src/hooks/useRecipes.ts';
import { useRefreshRecipes } from '../src/hooks/useRefreshRecipes.ts';
import { RecipeChanges } from '../src/utils/recipeChanges.ts';

const realConsoleError = console.error;
beforeEach(() => (console.error = () => undefined)); // The failures scripted here are logged by design.
afterEach(() => {
  cleanup();
  console.error = realConsoleError;
});

const r = (id, title = id) => ({ id, title });
/** Each recipe's version is its title. */
const answer = (...recipes) => ({
  storage: 'cosmos',
  recipes,
  etags: new Map(recipes.map(({ id, title }) => [id, `"${title}"`])),
});

/** A loaded list of soup and bread. Loads answer only when told, also after they were aborted. */
async function loaded() {
  const loads = [];
  const toasts = [];
  let generation = 0;
  const auth = {
    authReady: true,
    session: { userId: 'u1', storage: 'cosmos' },
    setStorageMode: () => undefined,
    expireSession: () => toasts.push('expired'),
    captureSession: () => {
      const mine = generation;
      return () => mine === generation;
    },
    load: (_mode, signal) => new Promise((resolve, reject) => loads.push({ resolve, reject, signal })),
  };
  const { result, rerender } = renderHook(() => {
    const list = useRecipes(auth);
    const [selectedRecipe, setSelectedRecipe] = useState(null);
    const [changes] = useState(() => new RecipeChanges());
    const refresh = useRefreshRecipes({
      ...list,
      storageMode: 'cosmos',
      captureSession: auth.captureSession,
      notify:(message) => toasts.push(message),
      selectedRecipe,
      setSelectedRecipe,
      changes,
    });
    return { ...list, ...refresh };
  });
  const finish = (index, ...recipes) => act(async () => loads[index].resolve(answer(...recipes)));
  await finish(0, r('soup'), r('bread'));
  return {
    result,
    loads,
    toasts,
    finish,
    press: () => act(() => result.current.refresh()),
    titles: () => result.current.recipes.map(({ title }) => title),
    version: (id) => result.current.versions.get(id),
    endSession: () => {
      generation += 1;
      rerender();
    },
  };
}

test('recipes imported, or replaced by a restore, while it ran stay, with their versions', async () => {
  const t = await loaded();
  t.press();
  act(() => {
    t.result.current.versions.recordEach([r('soup'), r('pie')], new Map([['soup', '"restored"'], ['pie', '"imported"']]));
    t.result.current.setRecipes((list) => [r('pie'), ...list.map((x) => (x.id === 'soup' ? r('soup', 'restored soup') : x))]);
  });
  await t.finish(1, r('soup', 'changed soup'), r('bread'), r('pie', 'old pie'));
  assert.deepEqual(t.titles(), ['pie', 'restored soup', 'bread']);
  assert.deepEqual([t.version('soup'), t.version('pie')], ['"restored"', '"imported"']);
});

test('a recipe added and deleted while it ran does not come back', async () => {
  const t = await loaded();
  t.press();
  act(() => t.result.current.setRecipes((list) => [r('copy'), ...list]));
  act(() => t.result.current.setRecipes((list) => list.filter(({ id }) => id !== 'copy')));
  await t.finish(1, r('copy'), r('soup'), r('bread'));
  assert.deepEqual(t.titles(), ['soup', 'bread']);
});

test('it leaves out no change where no versions are known, as in browser-only mode', async () => {
  const t = await loaded();
  act(() => t.result.current.versions.clear());
  t.press();
  await act(async () =>
    t.loads[1].resolve({ storage: 'browser-local', recipes: [r('soup', 'new soup'), r('bread')], etags: new Map() })
  );
  assert.deepEqual(t.titles(), ['new soup', 'bread']);
});

test("the meal plan's read waits for it, sends nothing meanwhile, and then asks again", async () => {
  const t = await loaded();
  t.press();
  let outcome = 'waiting';
  act(() => void t.result.current.refreshRecipes().then((o) => (outcome = o)));
  await act(async () => undefined);
  // Answered at once, the meal plan would ask again at once, in a loop.
  assert.equal(outcome, 'waiting');
  assert.equal(t.loads.length, 2);
  await t.finish(1, r('soup'), r('bread'));
  assert.equal(outcome, 'dropped', 'it was read before the question, so it does not answer it');
  act(() => void t.result.current.refreshRecipes());
  assert.equal(t.loads.length, 3);
});

test("it takes the place of the meal plan's read, which would only add", async () => {
  const t = await loaded();
  let outcome;
  act(() => void t.result.current.refreshRecipes().then((o) => (outcome = o)));
  t.press();
  assert.equal(t.loads[1].signal.aborted, true);
  await t.finish(1, r('old'));
  assert.equal(outcome, 'dropped');
  await t.finish(2, r('soup', 'new soup'));
  assert.deepEqual(t.titles(), ['new soup']);
});

test('a full load is not stopped by it, and stops it', async () => {
  const t = await loaded();
  act(() => void t.result.current.fetchUserRecipes('cosmos'));
  t.press();
  assert.equal(t.loads.length, 2, 'no second read');
  assert.equal(t.result.current.refreshing, true);
  await act(async () => undefined);
  assert.equal(t.result.current.refreshing, false);
  await t.finish(1, r('soup'));

  t.press();
  act(() => void t.result.current.fetchUserRecipes('cosmos'));
  await t.finish(3, r('newest'));
  await t.finish(2, r('old'));
  assert.deepEqual(t.titles(), ['newest']);
  assert.deepEqual(t.toasts, []);
  assert.equal(t.result.current.refreshing, false);
});

test('deleting all recipes meanwhile leaves the list empty', async () => {
  const t = await loaded();
  t.press();
  act(() => {
    t.result.current.cancelLoad();
    t.result.current.versions.clear();
    t.result.current.setRecipes([]);
  });
  await t.finish(1, r('soup'), r('bread'));
  assert.deepEqual(t.titles(), []);
  assert.deepEqual(t.toasts, []);
});

test('the next session sees neither its result nor its failure, and can refresh at once', async () => {
  const t = await loaded();
  t.press();
  await act(async () => t.loads[1].reject(new TypeError('Failed to fetch')));
  assert.equal(
    t.result.current.failure,
    'Your recipes could not be refreshed. The recipe service could not be reached.'
  );
  t.endSession();
  assert.equal(t.result.current.failure, null);

  t.press();
  act(() => t.result.current.clearRecipes());
  t.endSession();
  assert.equal(t.result.current.refreshing, false);
  t.press();
  assert.equal(t.loads.length, 4, 'not held back by the read before it');
  await t.finish(2, r('theirs'));
  assert.deepEqual(t.titles(), []);
  assert.deepEqual(t.toasts, []);
});
