// Delete-all also waits for a write that the same user started in a session that has since ended:
// it can still reach the server, and landing after the delete it would bring its recipe back.
// Every answer is a promise the test holds.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError } from '../src/utils/errors.ts';
import { hasUnansweredWrite, trackWrite } from '../src/utils/writesInFlight.ts';

const RECIPE = { id: 'r1', title: 'Soup', tags: [], ingredients: [], steps: [], favorite: false, rating: 0 };
const noop = () => undefined;
/** A meal plan or shopping list with nothing to save. */
const DOCUMENT = { status: 'loading', saving: false, problem: null, hold: async () => undefined, release: noop, clear: noop };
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

function setup() {
  const calls = [];
  let generation = 0;
  const held = (name) => () => new Promise((answer, fail) => calls.push({ name, answer, fail }));
  const api = { createRecipe: held('create'), updateRecipe: held('update'), getRecipe: held('get') };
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
      notify: noop,
      setRecipes,
      setSelectedRecipe,
      versions,
    };
    return {
      mutations: useRecipeMutations({ ...context, recipes, api }),
      deleteAll: useDeleteAllData({
        ...context,
        reloadRecipes: noop,
        writesInFlight: false,
        documents: { mealPlan: DOCUMENT, shoppingList: DOCUMENT },
        deleteAll: held('deleteAll'),
      }),
    };
  });
  const signIn = (userId) => {
    generation += 1;
    setCurrentSession(userId && { userId, provider: 'entra-external-id', storage: 'cosmos' });
    rerender();
  };
  const sent = (name) => calls.filter((c) => c.name === name).length;
  return { result, calls, signIn, sent };
}

/** Starts an action without waiting for its end, which comes back in an object. */
async function start(action) {
  let done;
  await act(async () => {
    done = Promise.allSettled([action()]);
  });
  return { done };
}
const askDelete = (view, parts = ['recipes']) =>
  start(() => view.result.current.deleteAll.handleDeleteAll('DELETE', parts));

const WRITES = {
  'a new recipe': (m) => m.handleSave({ title: 'New' }, null, noop),
  'an edit': (m) => m.handleSave({ title: 'Mine' }, RECIPE, noop),
  'a copy': (m) => m.handleDuplicate(RECIPE),
};
const ENDS = {
  saved: (call) => call.answer({ recipe: { ...RECIPE, id: 'late' }, etag: '"1"' }),
  failed: (call) => call.fail(new ApiError('No', 500)),
};

for (const [name, write] of Object.entries(WRITES)) {
  for (const [how, end] of Object.entries(ENDS)) {
    test(`after signing back in, the delete waits until ${name} from before has ${how}`, async () => {
      const view = setup();
      view.signIn('alice');
      const { done } = await start(() => write(view.result.current.mutations));
      view.signIn(null);
      view.signIn('alice');
      assert.equal(view.result.current.deleteAll.waitingForWrites, true);
      await askDelete(view);
      assert.equal(view.sent('deleteAll'), 0);

      await act(async () => {
        end(view.calls[0]);
        await done;
      });
      assert.equal(view.result.current.deleteAll.waitingForWrites, false, 'the dialog is told without another click');
      await askDelete(view);
      assert.equal(view.sent('deleteAll'), 1);
    });
  }
}

for (const parts of [['mealPlan'], ['shoppingList'], ['mealPlan', 'shoppingList']]) {
  test(`a recipe write from before does not hold back a delete of only ${parts.join(' and ')}`, async () => {
    const view = setup();
    view.signIn('alice');
    const { done } = await start(() => WRITES['a new recipe'](view.result.current.mutations));
    view.signIn(null);
    view.signIn('alice');
    assert.equal(view.result.current.deleteAll.waitingForWrites, true);
    await askDelete(view, [...parts, 'recipes']);
    assert.equal(view.sent('deleteAll'), 0, 'with the recipes it does');
    await askDelete(view, parts);
    assert.equal(view.sent('deleteAll'), 1);
    await act(async () => {
      ENDS.failed(view.calls[0]);
      await done;
    });
  });
}

test("one person's unanswered write does not hold back another's delete", async () => {
  const view = setup();
  view.signIn('alice');
  const { done } = await start(() => WRITES['a new recipe'](view.result.current.mutations));
  view.signIn('bob');
  assert.equal(view.result.current.deleteAll.waitingForWrites, false);
  await askDelete(view);
  assert.equal(view.sent('deleteAll'), 1);
  await act(async () => {
    ENDS.failed(view.calls[0]);
    await done;
  });
});

test('trackWrite counts each write of a user, and passes on its result or its own error', async () => {
  let finish;
  const first = trackWrite('carol', () => new Promise((resolve) => (finish = resolve)));
  const failure = new Error('no');
  const throws = () => {
    throw failure;
  };
  for (const write of [() => Promise.reject(failure), throws]) {
    await assert.rejects(trackWrite('carol', write), (err) => err === failure);
    assert.equal(hasUnansweredWrite('carol'), true, 'the first one is still unanswered');
  }
  finish('saved');
  assert.equal(await first, 'saved');
  assert.equal(hasUnansweredWrite('carol'), false);
  assert.equal(await trackWrite(undefined, async () => 'nobody'), 'nobody');
  assert.equal(hasUnansweredWrite(undefined), false);
});
