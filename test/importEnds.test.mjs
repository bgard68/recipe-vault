// Two ends of an import: a file that holds nothing to import says so plainly, and a chunk already
// sent when the session ends holds back the same user's delete-all, because aborting the request
// does not stop the server from saving it.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { useImportExport } from '../src/hooks/useImportExport.ts';
import { NO_RECIPES_IN_FILE, NOT_A_BACKUP } from '../src/utils/importMessage.ts';
import { hasUnansweredWrite, trackAbortableWrite } from '../src/utils/writesInFlight.ts';

const noop = () => undefined;
const realConsoleError = console.error;
let restoreApi = noop;

beforeEach(() => {
  // The bad files here are logged by design; anything else still shows.
  console.error = (...args) => {
    if (!String(args[0]).startsWith('[recipe-vault]')) realConsoleError(...args);
  };
});
afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = noop;
  setCurrentSession(null);
  mock.timers.reset();
  console.error = realConsoleError;
});

/** Both hooks as App.tsx wires them, against a server that answers only when the test says so. */
function setup() {
  const sent = [];
  const notes = [];
  let deletes = 0;
  let generation = 0;
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      // As a browser's fetch: an abort rejects at once, whatever the server does with the request.
      fetch: (_url, init) =>
        new Promise((resolve, reject) => {
          sent.push({ resolve });
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        }),
      random: () => 0,
    },
  });
  const { result, rerender } = renderHook(() => {
    const [recipes, setRecipes] = useState([]);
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
      versions,
    };
    const importExport = useImportExport({ ...context, recipes });
    const deleteAll = useDeleteAllData({
      ...context,
      setSelectedRecipe,
      reloadRecipes: noop,
      writesInFlight: importExport.importing,
      deleteAll: async () => ((deletes += 1), { deletedCount: 0 }),
    });
    return { importExport, deleteAll };
  });
  const signIn = (userId) =>
    act(() => {
      generation += 1;
      setCurrentSession(userId && { userId, provider: 'entra-external-id', storage: 'cosmos' });
      rerender();
    });
  /** Starts an import and lets it run until it waits; `done` settles when it ends. */
  const pick = async (text) => {
    let done;
    await act(async () => {
      done = result.current.importExport.handleImportFile({ target: { value: 'x', files: [{ text: async () => text }] } });
      await new Promise((resolve) => setImmediate(resolve));
    });
    return { done };
  };
  const askDelete = () => act(() => result.current.deleteAll.handleDeleteAll('DELETE', ['recipes']));
  return { sent, notes, signIn, pick, askDelete, waiting: () => result.current.deleteAll.waitingForWrites, deletes: () => deletes };
}

test('a file with nothing to import says what is wrong and what to do', async () => {
  const cases = {
    'not json': NOT_A_BACKUP,
    '[{"title":"Cut o': NOT_A_BACKUP,
    '': NOT_A_BACKUP,
    '{"other":1}': NOT_A_BACKUP,
    null: NOT_A_BACKUP,
    '[]': NO_RECIPES_IN_FILE,
    '{"recipes":[]}': NO_RECIPES_IN_FILE,
    '[{"name":"No title"},7,null]': NO_RECIPES_IN_FILE,
  };
  for (const [text, message] of Object.entries(cases)) {
    const view = setup();
    await act(async () => (await view.pick(text)).done);
    assert.deepEqual(view.notes, [message], text);
    assert.equal(view.sent.length, 0, text);
    assert.match(message, /^Nothing was imported: .*“Export recipes”\.$/);
    cleanup();
    restoreApi();
  }
});

test('after signing back in, delete-all waits for a chunk sent before, and is freed on its own', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const view = setup();
  view.signIn('alice');
  const { done } = await view.pick('[{"title":"Late"}]');
  assert.equal(view.sent.length, 1);

  view.signIn(null);
  await act(() => done);
  view.signIn('alice');
  assert.equal(view.waiting(), true);
  await view.askDelete();
  assert.equal(view.deletes(), 0);

  // As long as one attempt may take to answer: 30 s.
  act(() => mock.timers.tick(29_999));
  assert.equal(view.waiting(), true);
  act(() => mock.timers.tick(1));
  assert.equal(view.waiting(), false, 'the dialog is told without another click');
  await view.askDelete();
  assert.equal(view.deletes(), 1);
  assert.deepEqual(view.notes, ['Deleted 0 recipes']);
});

test("a stopped import does not hold back another person's delete-all", async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const view = setup();
  view.signIn('alice');
  const { done } = await view.pick('[{"title":"Late"}]');
  view.signIn('bob');
  await act(() => done);
  assert.equal(view.waiting(), false);
  await view.askDelete();
  assert.equal(view.deletes(), 1);
  act(() => mock.timers.tick(30_000));
});

test('only a write cut off by the end of its session counts on: not one that was answered, nor one the closing app cut off', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const aborted = new DOMException('Stopped', 'AbortError');
  const cases = [
    { ended: true, error: aborted, counts: true },
    { ended: true, error: new Error('Refused by the server'), counts: false },
    { ended: false, error: aborted, counts: false },
  ];
  for (const { ended, error, counts } of cases) {
    await assert.rejects(trackAbortableWrite('carol', () => !ended, () => Promise.reject(error)), (err) => err === error);
    assert.equal(hasUnansweredWrite('carol'), counts, `${error.message}, session ended: ${ended}`);
    mock.timers.tick(30_000);
    assert.equal(hasUnansweredWrite('carol'), false);
  }
});

test('an import that was answered holds nothing back afterwards', async () => {
  const view = setup();
  view.signIn('alice');
  const { done } = await view.pick('[{"title":"New"}]');
  assert.equal(view.waiting(), true);
  await act(async () => {
    view.sent[0].resolve(
      new Response('{"importedCount":1,"recipes":[{"id":"n","title":"New"}],"etags":{}}', {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await done;
  });
  assert.deepEqual(view.notes, ['Imported 1 recipe']);
  view.signIn(null);
  view.signIn('alice');
  assert.equal(view.waiting(), false);
});
