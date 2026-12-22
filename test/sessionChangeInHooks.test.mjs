// When the session changes while a hook waits for the API, the first user's failure is logged but
// not shown to the next user, and no follow-up request is sent in the next user's session. Every
// answer is a promise the test holds.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { useImportExport } from '../src/hooks/useImportExport.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { useRestoreSamples } from '../src/hooks/useRestoreSamples.ts';
import { ApiError } from '../src/utils/errors.ts';

const RECIPE = { id: 'r1', title: 'Soup', tags: [], ingredients: [], steps: [], favorite: false, rating: 0 };
const failure = () => new ApiError('First user only', 500);
const changedElsewhere = () => new ApiError('Changed', 412);

const realConsoleError = console.error;
let logged;
let restoreApi = () => undefined;

beforeEach(() => {
  logged = [];
  // Only what reportError writes; Node sends its own warnings through console.error as well.
  console.error = (...args) => {
    if (String(args[0]).startsWith('[recipe-vault]')) logged.push(args);
    else realConsoleError(...args);
  };
});
afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
  console.error = realConsoleError;
});

/** The hooks of App.tsx over an API whose every call the test settles, and a session it can change. */
function setup() {
  const calls = [];
  const notes = [];
  const questions = [];
  let generation = 0;
  const held = (name) => () => new Promise((answer, fail) => calls.push({ name, answer, fail }));
  const api = {
    createRecipe: held('create'),
    updateRecipe: held('update'),
    deleteRecipe: held('delete'),
    getRecipe: held('get'),
  };
  // Restore and import go through the real API client, so their calls are held at the fetch.
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch: held('fetch') },
  });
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
      mutations: useRecipeMutations({ ...context, recipes, api, confirm: (q) => (questions.push(q), true) }),
      restore: useRestoreSamples(context),
      importExport: useImportExport({ ...context, recipes }),
      deleteAll: useDeleteAllData({
        ...context,
        reloadRecipes: () => undefined,
        writesInFlight: false,
        deleteAll: held('deleteAll'),
      }),
    };
  });
  return { result, rerender, calls, notes, questions, changeSession: () => (generation += 1) };
}

/**
 * Starts an action and returns once it waits for its first answer. The action's own promise comes
 * back inside an object, because an async function would otherwise wait for it to end.
 */
async function start(action) {
  let done;
  await act(async () => {
    done = action();
  });
  return { done };
}

const ACTIONS = {
  'a favorite': (r) => r.mutations.handleToggleFavorite(RECIPE),
  'a duplicate': (r) => r.mutations.handleDuplicate(RECIPE),
  'a delete': (r) => r.mutations.handleDelete(RECIPE),
};
for (const [name, run] of Object.entries(ACTIONS)) {
  for (const changed of [true, false]) {
    test(`${name} that fails ${changed ? 'after the session changed is only logged' : 'in the same session is shown'}`, async () => {
      const view = setup();
      const { done } = await start(() => run(view.result.current));
      if (changed) view.changeSession();
      await act(async () => {
        view.calls[0].fail(failure());
        await done;
      });
      assert.deepEqual(view.notes, changed ? [] : ['First user only']);
      assert.equal(logged.length, 1);
    });
  }
}

test('a favorite refused (412) after the session changed does not read the recipe as the next user', async () => {
  const view = setup();
  const { done } = await start(() => view.result.current.mutations.handleToggleFavorite(RECIPE));
  view.changeSession();
  await act(async () => {
    view.calls[0].fail(changedElsewhere());
    await done;
  });
  assert.deepEqual(view.calls.map((c) => c.name), ['update']);
  assert.deepEqual(view.notes, []);
});

test('a reload after a 412 that fails once the session changed is only logged', async () => {
  const view = setup();
  const { done } = await start(() => view.result.current.mutations.handleToggleFavorite(RECIPE));
  await act(async () => view.calls[0].fail(changedElsewhere()));
  assert.equal(view.calls[1].name, 'get');
  view.changeSession();
  await act(async () => {
    view.calls[1].fail(failure());
    await done;
  });
  assert.deepEqual(view.notes, []);
  assert.equal(logged.length, 1);
});

test('a delete refused (412) after the session changed asks the next user nothing and deletes nothing', async () => {
  const view = setup();
  const { done } = await start(() => view.result.current.mutations.handleDelete(RECIPE));
  view.changeSession();
  await act(async () => {
    view.calls[0].fail(changedElsewhere());
    await done;
  });
  assert.deepEqual(view.questions, []);
  assert.deepEqual(view.calls.map((c) => c.name), ['delete']);
});

test('a delete whose version is read while the session changes is not sent again', async () => {
  const view = setup();
  const { done } = await start(() => view.result.current.mutations.handleDelete(RECIPE));
  await act(async () => view.calls[0].fail(changedElsewhere()));
  assert.equal(view.calls[1].name, 'get');
  view.changeSession();
  await act(async () => {
    view.calls[1].answer({ recipe: RECIPE, etag: '"next-user"' });
    await done;
  });
  assert.deepEqual(view.calls.map((c) => c.name), ['delete', 'get']);
});

/** A form save refused with a 412 that carried no version, so the conflict dialog is open. */
async function openConflict() {
  const view = setup();
  const { done } = await start(() => view.result.current.mutations.handleSave({ title: 'Mine' }, RECIPE, () => undefined));
  await act(async () => {
    view.calls[0].fail(changedElsewhere());
    await done;
  });
  assert.ok(view.result.current.mutations.conflict);
  return view;
}

test('"Keep my changes" does not save the edits in a session that began while it read the version', async () => {
  const view = await openConflict();
  const { done } = await start(() => view.result.current.mutations.keepMyChanges());
  view.changeSession();
  await act(async () => {
    view.calls[1].answer({ recipe: RECIPE, etag: '"next-user"' });
    await done;
  });
  assert.deepEqual(view.calls.map((c) => c.name), ['update', 'get']);
});

for (const choice of ['keepMyChanges', 'loadTheirVersion']) {
  test(`${choice} that fails after the session changed is only logged`, async () => {
    const view = await openConflict();
    const { done } = await start(() => view.result.current.mutations[choice]());
    view.changeSession();
    await act(async () => {
      view.calls[1].fail(failure());
      await done;
    });
    assert.deepEqual(view.notes, []);
    assert.equal(logged.length, 1);
  });
}

test('a samples restore that fails after the session changed shows the next user no error', async () => {
  const view = setup();
  const { done } = await start(() => view.result.current.restore.handleRestoreSamples('missing'));
  view.changeSession();
  await act(async () => {
    view.calls[0].answer(new Response('{"error":"First user only"}', { status: 500 }));
    await done;
  });
  assert.equal(view.result.current.restore.restoreError, null);
  assert.equal(logged.length, 1);
});

test('a delete-all that fails after sign-out does not show in the dialog the next user opened', async () => {
  const view = setup();
  act(() => view.result.current.deleteAll.openDeleteAll());
  const { done } = await start(() => view.result.current.deleteAll.handleDeleteAll('DELETE', ['recipes']));
  // As App.tsx's sign-out does; then the next user opens the dialog.
  act(() => view.result.current.deleteAll.closeDeleteAll());
  view.changeSession();
  act(() => view.result.current.deleteAll.openDeleteAll());
  await act(async () => {
    view.calls[0].fail(failure());
    await done;
  });
  assert.equal(view.result.current.deleteAll.showDeleteAll, true);
  assert.equal(view.result.current.deleteAll.deleteAllError, null);
  assert.equal(logged.length, 1);
});

test('an import chunk refused as too large after the session changed is not sent again in halves', async () => {
  const view = setup();
  const file = { text: async () => JSON.stringify([{ title: 'A' }, { title: 'B' }]) };
  const { done } = await start(() =>
    view.result.current.importExport.handleImportFile({ target: { value: 'x', files: [file] } })
  );
  assert.equal(view.calls.length, 1);
  // No render in between, so the effect that aborts the import has not run yet.
  view.changeSession();
  await act(async () => {
    view.calls[0].answer(new Response('{"error":"Too large"}', { status: 413 }));
    await done;
  });
  assert.equal(view.calls.length, 1);
  assert.deepEqual(view.notes, []);
});
