// What one person left running does not hold back the next one on the same page: each busy flag is
// let go when the session ends, and a late finish from the old session does not clear the flag the
// new one has set. Also the clean-up hook itself. Every answer is a promise the test holds.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { useRestoreSamples } from '../src/hooks/useRestoreSamples.ts';
import { useSessionEnd } from '../src/hooks/useSessionEnd.ts';
import { ApiError } from '../src/utils/errors.ts';

const RECIPE = { id: 'r1', title: 'Soup', tags: [], ingredients: [], steps: [], favorite: false, rating: 0 };
const noop = () => undefined;

const realConsoleError = console.error;
let restoreApi = noop;

beforeEach(() => {
  // The failures scripted here are logged by design; anything else still shows.
  console.error = (...args) => {
    if (!String(args[0]).startsWith('[recipe-vault]')) realConsoleError(...args);
  };
});
afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = noop;
  console.error = realConsoleError;
});

/** The hooks of App.tsx over an API whose every call the test settles, and a session it can change. */
function setup() {
  const calls = [];
  const notes = [];
  let generation = 0;
  const held = (name) => () => new Promise((answer, fail) => calls.push({ name, answer, fail }));
  const api = {
    createRecipe: held('create'),
    updateRecipe: held('update'),
    deleteRecipe: held('delete'),
    getRecipe: held('get'),
  };
  // A restore goes through the real API client, so it is held at the fetch.
  restoreApi = replaceApiDependenciesForTests({ getToken: async () => 'token', retry: { fetch: held('fetch') } });
  const { result, rerender } = renderHook(() => {
    const [recipes, setRecipes] = useState([RECIPE]);
    const [, setSelectedRecipe] = useState(null);
    const [versions] = useState(() => new RecipeVersions());
    const context = {
      storageMode: 'cosmos',
      captureSession: () => {
        const started = generation;
        return () => started === generation;
      },
      notify: (message) => notes.push(message),
      setRecipes,
      setSelectedRecipe,
      versions,
    };
    return {
      mutations: useRecipeMutations({ ...context, recipes, api }),
      restore: useRestoreSamples(context),
      deleteAll: useDeleteAllData({
        ...context,
        reloadRecipes: noop,
        writesInFlight: false,
        deleteAll: held('deleteAll'),
      }),
    };
  });
  return {
    result,
    rerender,
    calls,
    notes,
    /** As in the app, where a session change is React state and so always renders. */
    changeSession: () => {
      generation += 1;
      rerender();
    },
  };
}

/** Starts an action; returns once it waits for its answer, with that call and the action's end. */
async function start(view, action) {
  const before = view.calls.length;
  let done;
  await act(async () => {
    done = Promise.allSettled([action(view.result.current)]);
  });
  return { sent: view.calls.length - before, call: view.calls.at(-1), done };
}

/** Fails a started action's request and waits for the action to end. */
async function fail({ call, done }) {
  await act(async () => {
    if (call.name === 'fetch') call.answer(new Response('{"error":"No"}', { status: 500 }));
    else call.fail(new ApiError('No', 500));
    await done;
  });
}

/** A save refused with a 412 that carried no version, so either choice reads the recipe first. */
async function openConflict(view) {
  const { call, done } = await start(view, (r) => r.mutations.handleSave({ title: 'Mine' }, RECIPE, noop));
  await act(async () => {
    call.fail(new ApiError('Changed', 412));
    await done;
  });
  assert.ok(view.result.current.mutations.conflict);
}

const ACTIONS = {
  'a save': {
    run: (r) => r.mutations.handleSave({ title: 'New' }, null, noop),
    busy: (r) => r.mutations.saving,
  },
  '"Keep my changes"': {
    prepare: openConflict,
    run: (r) => r.mutations.keepMyChanges(),
    busy: (r) => r.mutations.resolving,
  },
  '"Load their version"': {
    prepare: openConflict,
    run: (r) => r.mutations.loadTheirVersion(),
    busy: (r) => r.mutations.resolving,
  },
  'a duplicate': {
    run: (r) => r.mutations.handleDuplicate(RECIPE),
    busy: (r) => r.mutations.duplicating,
  },
  'a favorite': {
    run: (r) => r.mutations.handleToggleFavorite(RECIPE),
    busy: (r) => r.mutations.quickUpdatingIds.has(RECIPE.id),
  },
  'a samples restore': {
    run: (r) => r.restore.handleRestoreSamples('missing'),
    busy: (r) => r.restore.restoringSamples,
  },
  'a delete-all': {
    run: (r) => r.deleteAll.handleDeleteAll('DELETE', ['recipes']),
    busy: (r) => r.deleteAll.deletingAll,
  },
};

for (const [name, { prepare = noop, run, busy }] of Object.entries(ACTIONS)) {
  test(`${name} still running when the session ends does not keep the next person waiting`, async () => {
    const view = setup();
    await prepare(view);
    const first = await start(view, run);
    assert.equal(first.sent, 1);
    assert.equal(busy(view.result.current), true);

    view.changeSession();
    assert.equal(busy(view.result.current), false);
    await prepare(view);
    const second = await start(view, run);
    assert.equal(second.sent, 1, "the next person's own action is sent");
    assert.equal(busy(view.result.current), true);

    // The first person's request ends late: the next one's is still running, and still guarded.
    await fail(first);
    assert.equal(busy(view.result.current), true);
    assert.equal((await start(view, run)).sent, 0, 'a second click still sends nothing');

    await fail(second);
    assert.equal(busy(view.result.current), false);
  });

  test(`${name} stays busy over a render in the same session`, async () => {
    const view = setup();
    await prepare(view);
    const only = await start(view, run);
    view.rerender();
    assert.equal(busy(view.result.current), true);
    assert.equal((await start(view, run)).sent, 0);
    await fail(only);
    assert.equal(busy(view.result.current), false);
  });
}

/** Runs a delete-all that succeeds, and returns the message shown for it. */
async function deleteThree(view) {
  const { call, done } = await start(view, ACTIONS['a delete-all'].run);
  await act(async () => {
    call.answer({ deletedCount: 3 });
    await done;
  });
  return view.notes.at(-1);
}

test("a delete-all that fails after the session changed leaves the next person's error and message alone", async () => {
  const view = setup();
  act(() => view.result.current.deleteAll.openDeleteAll());
  const first = await start(view, ACTIONS['a delete-all'].run);
  // As App.tsx's clean-up does at the end of a session; then the next person opens the dialog.
  act(() => view.result.current.deleteAll.closeDeleteAll());
  view.changeSession();
  act(() => view.result.current.deleteAll.openDeleteAll());
  await fail(first);
  assert.equal(view.result.current.deleteAll.deleteAllError, null);
  assert.equal(await deleteThree(view), 'Deleted 3 recipes');
});

test("a delete-all that failed for the first person does not change the next one's message", async () => {
  const view = setup();
  await fail(await start(view, ACTIONS['a delete-all'].run));
  view.changeSession();
  assert.equal(await deleteThree(view), 'Deleted 3 recipes');
});

test('in the same session a failed delete-all still leaves the count out of the next message', async () => {
  const view = setup();
  await fail(await start(view, ACTIONS['a delete-all'].run));
  assert.equal(view.result.current.deleteAll.deleteAllError, 'No');
  assert.equal(await deleteThree(view), 'Deleted all your recipes');
  assert.equal(await deleteThree(view), 'Deleted 3 recipes');
});

test('the clean-up runs once each time a session ends, and not on a sign-in or a renewal', () => {
  const ended = [];
  const { rerender } = renderHook(({ userId }) => useSessionEnd(userId, () => ended.push(userId)), {
    initialProps: { userId: undefined },
  });
  const seenAfter = (userId) => {
    rerender({ userId });
    return ended.length;
  };
  assert.equal(seenAfter('alice'), 0, 'sign-in');
  assert.equal(seenAfter('alice'), 0, 'a renewal: a new session object for the same user');
  assert.equal(seenAfter(undefined), 1, 'sign-out or expiry');
  assert.equal(seenAfter(undefined), 1);
  assert.equal(seenAfter('bob'), 1, 'the next sign-in');
  assert.equal(seenAfter('carol'), 2, 'one user directly in place of another');
});
