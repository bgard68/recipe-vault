// Undo and Recently deleted over HTTP, against the routes of the contract: what is sent, what is sent again
// after a lost answer, and what is made of an answer that is not as agreed.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import {
  emptyDeletedRecipes,
  isRestoreUnclear,
  listDeletedRecipes,
  removeDeletedRecipe,
  RestoreRefusedError,
} from '../src/api/deletedRecipesApi.ts';
import { deleteRecipe, replaceApiDependenciesForTests, restoreDeletedRecipe } from '../src/api/recipesApi.ts';
import { ApiError } from '../src/utils/errors.ts';

const DELETED_ID = `deleted-${'a1'.repeat(32)}`;
const DELETED = { deletedId: DELETED_ID, recipeId: 'r1' };
const ENTRY = { deletedId: DELETED_ID, recipeId: 'r1', title: 'Chili', deletedAt: '2026-12-31T10:00:00.000Z', daysLeft: 30 };
const RECIPE = {
  id: 'r1',
  userId: 'u1',
  title: 'Chili',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 3,
  favorite: true,
  tags: ['quick'],
  ingredients: [{ id: 'i1', amount: '1', unit: 'cup', item: 'beans' }],
  steps: ['Boil.'],
  notes: 'Hot',
  imageUrl: undefined,
  sourceUrl: undefined,
  photo: 'abcdefabcdefabcd',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

const json = (status, body, headers = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const text = (status, body) => () => new Response(body, { status });
const noContent = () => new Response(null, { status: 204 });
const dropped = () => {
  throw new TypeError('connection reset');
};

let calls;
let undoSeam = () => undefined;
function answer(...steps) {
  calls = [];
  const fetch = async (url, init) => {
    calls.push({ path: url.slice(url.indexOf('/api/')), method: init.method, body: init.body, headers: new Headers(init.headers) });
    return steps[Math.min(calls.length, steps.length) - 1]();
  };
  undoSeam();
  undoSeam = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch, sleep: async () => undefined, random: () => 0 },
  });
}
const sent = () => calls.map(({ method, path }) => `${method} ${path}`);
const failure = (promise) => promise.then(() => assert.fail('it did not reject'), (err) => err);

beforeEach(() => setCurrentSession({ userId: 'u1', provider: 'entra-external-id', storage: 'cosmos' }));
afterEach(() => {
  undoSeam();
  undoSeam = () => undefined;
  setCurrentSession(null);
});

test('a delete asks for one that can be undone, and returns what undoes it', async () => {
  answer(json(200, { deleted: true, id: 'r1', deletedId: DELETED_ID }));
  assert.deepEqual(await deleteRecipe('r1', 'cosmos', '"v1"'), DELETED);
  assert.deepEqual(sent(), ['DELETE /api/recipes/r1?undo=true']);
  assert.equal(calls[0].headers.get('If-Match'), '"v1"');
});

for (const [name, body] of [
  ['no deletedId', { deleted: true, id: 'r1' }],
  ['one of another form', { deleted: true, id: 'r1', deletedId: '../../me/data' }],
  ['one with a line break after it', { deleted: true, id: 'r1', deletedId: `${DELETED_ID}\n` }],
  ['one that is no text', { deleted: true, id: 'r1', deletedId: [DELETED_ID] }],
  ['nothing', null],
]) {
  test(`a delete whose answer has ${name} is done, without an undo`, async () => {
    answer(json(200, body));
    assert.equal(await deleteRecipe('r1', 'cosmos'), undefined);
  });
}

test('a delete whose first answer was lost is done, without an undo', async () => {
  answer(dropped, json(404, { error: 'Recipe not found.' }));
  assert.equal(await deleteRecipe('r1', 'cosmos'), undefined);
});

test('a delete refused while the app is updated is a 409 in the words of the API, sent once', async () => {
  answer(json(409, { error: 'Recipes cannot be deleted for a few minutes while the app is updated. Nothing was deleted.' }));
  const err = await failure(deleteRecipe('r1', 'cosmos'));
  assert.equal(err.status, 409);
  assert.match(err.message, /Nothing was deleted/);
  assert.equal(calls.length, 1);
});

test('the list is read as it is, newest first', async () => {
  const older = { ...ENTRY, deletedId: `deleted-${'b2'.repeat(32)}`, recipeId: 'r2', title: 'Pie', daysLeft: 1 };
  answer(json(200, { recipes: [ENTRY, older], full: true }));
  assert.deepEqual(await listDeletedRecipes(), { recipes: [ENTRY, older], full: true });
  assert.deepEqual(sent(), ['GET /api/deleted-recipes']);
});

test('an empty list is no error, and is full only when the API says so', async () => {
  answer(json(200, { recipes: [], full: 'yes' }));
  assert.deepEqual(await listDeletedRecipes(), { recipes: [], full: false });
});

for (const [daysLeft, shown] of [[0, 1], [-4, 1], [31, 30], [1e9, 30], [2.2, 3], ['12', 1], [null, 1], [undefined, 1]]) {
  test(`daysLeft ${String(daysLeft)} (${typeof daysLeft}) becomes ${shown}`, async () => {
    answer(json(200, { recipes: [{ ...ENTRY, daysLeft }], full: false }));
    assert.equal((await listDeletedRecipes()).recipes[0].daysLeft, shown);
  });
}

test('a hostile title stays text, and a very long one is cut', async () => {
  const html = '<img src=x onerror=alert(1)>';
  answer(json(200, { recipes: [{ ...ENTRY, title: html }, { ...ENTRY, title: 'x'.repeat(5000) }], full: false }));
  const { recipes } = await listDeletedRecipes();
  assert.equal(recipes[0].title, html);
  assert.equal(recipes[1].title.length, 200);
});

for (const [name, change] of [
  ['a deletedId that is a path', { deletedId: '../recipes/r1' }],
  ['no recipeId', { recipeId: undefined }],
  ['a title that is no text', { title: { toString: 'x' } }],
  ['a blank title', { title: '  ' }],
  ['no usable date', { deletedAt: 'yesterday' }],
]) {
  test(`a list with ${name} is refused whole: "Delete all" must not delete what is not shown`, async () => {
    answer(json(200, { recipes: [ENTRY, { ...ENTRY, ...change }], full: false }));
    assert.equal((await failure(listDeletedRecipes())).name, 'DamagedAnswerError');
  });
}

for (const body of [null, [], { recipes: {} }, { recipes: [null] }, 'x']) {
  test(`${JSON.stringify(body)} is no list, and is not taken for an empty one`, async () => {
    answer(json(200, body));
    assert.equal((await failure(listDeletedRecipes())).name, 'DamagedAnswerError');
  });
}

test('a restore sends an empty JSON body and returns the recipe with its version', async () => {
  answer(json(200, { recipe: RECIPE, newId: false }, { ETag: '"v5"' }));
  assert.deepEqual(await restoreDeletedRecipe(DELETED, 'cosmos'), { recipe: RECIPE, etag: '"v5"', newId: false });
  assert.deepEqual(sent(), [`POST /api/deleted-recipes/${DELETED_ID}/restore`]);
  assert.equal(calls[0].body, '{}');
  assert.equal(calls[0].headers.get('Content-Type'), 'application/json');
});

test('a restore whose answer was lost is sent again, and the same answer is no second recipe', async () => {
  answer(dropped, json(503, {}), json(200, { recipe: RECIPE, newId: false }));
  assert.equal((await restoreDeletedRecipe(DELETED, 'cosmos')).recipe.id, 'r1');
  assert.equal(new Set(sent()).size, 1);
  assert.equal(calls.length, 3);
});

test('a recipe under another ID is a new ID, whatever the answer says', async () => {
  for (const newId of [true, undefined]) {
    answer(json(200, { recipe: { ...RECIPE, id: 'r9' }, newId }));
    const restored = await restoreDeletedRecipe(DELETED, 'cosmos');
    assert.deepEqual([restored.recipe.id, restored.newId], ['r9', true]);
  }
});

for (const limit of ['recipes', 'storage', 'photos']) {
  test(`a restore refused for its limit of ${limit} says which, and is sent once`, async () => {
    answer(json(422, { error: 'Too many.', code: limit }));
    const err = await failure(restoreDeletedRecipe(DELETED, 'cosmos'));
    assert.ok(err instanceof RestoreRefusedError && err instanceof ApiError);
    assert.deepEqual([err.limit, err.status, err.message], [limit, 422, 'Too many.']);
    assert.equal(isRestoreUnclear(err), false);
    assert.equal(calls.length, 1);
  });
}

for (const [name, step] of [
  ['an unknown code', json(422, { error: 'No.', code: 'constructor' })],
  ['no code', json(422, { error: 'No.' })],
  ['no JSON', text(422, '<html>')],
]) {
  test(`a 422 with ${name} is a plain refusal`, async () => {
    answer(step);
    const err = await failure(restoreDeletedRecipe(DELETED, 'cosmos'));
    assert.equal(err.name, 'ApiError');
    assert.equal(err.status, 422);
  });
}

test('a recipe that is not there any more is a 404, and that is clear', async () => {
  answer(json(404, { error: 'Recipe not found.' }));
  const err = await failure(restoreDeletedRecipe(DELETED, 'cosmos'));
  assert.equal(err.status, 404);
  assert.equal(isRestoreUnclear(err), false);
});

for (const [name, step] of [
  ['is not JSON', text(200, 'oops')],
  ['holds no recipe', json(200, { newId: false })],
  ['holds one without an ID', json(200, { recipe: { ...RECIPE, id: '' } })],
  ['holds one without a title', json(200, { recipe: { ...RECIPE, title: 7 } })],
  ['is null', json(200, null)],
]) {
  test(`when the answer to a restore ${name}, it is unclear whether it was done`, async () => {
    answer(step);
    assert.equal(isRestoreUnclear(await failure(restoreDeletedRecipe(DELETED, 'cosmos'))), true);
  });
}

for (const [name, steps, unclear] of [
  ['a connection that stays lost', [dropped, dropped, dropped], true],
  ['a 503 that stays', [json(503, {}), json(503, {}), json(503, {})], true],
  ['a refusal after an attempt whose answer was lost', [dropped, json(403, { error: 'No.' })], true],
  ['a refusal of the only attempt', [json(403, { error: 'No.' })], false],
]) {
  test(`after ${name}, it is ${unclear ? 'unclear' : 'clear'} whether a restore was done`, async () => {
    answer(...steps);
    assert.equal(isRestoreUnclear(await failure(restoreDeletedRecipe(DELETED, 'cosmos'))), unclear);
    assert.equal(calls.length, steps.length);
  });
}

test('fields of a wrong type in a restored recipe are put right, so that no card breaks on them', async () => {
  answer(json(200, { recipe: { ...RECIPE, tags: 'x', steps: null, photo: '../x', rating: 99, userId: 'other' } }));
  const { recipe } = await restoreDeletedRecipe(DELETED, 'cosmos');
  assert.deepEqual(
    [recipe.tags, recipe.steps, recipe.photo, recipe.rating, recipe.userId],
    [[], [], undefined, 5, 'u1']
  );
});

test('deleting one forever, and all of them', async () => {
  answer(noContent);
  await removeDeletedRecipe(DELETED_ID);
  await emptyDeletedRecipes();
  assert.deepEqual(sent(), [`DELETE /api/deleted-recipes/${DELETED_ID}`, 'DELETE /api/deleted-recipes']);
});

test('only deleting all of them is confirmed with the header, each time it is sent', async () => {
  answer(noContent);
  await removeDeletedRecipe(DELETED_ID);
  assert.equal(calls[0].headers.has('X-Confirm-Delete-All'), false);
  answer(dropped, noContent);
  await emptyDeletedRecipes();
  assert.deepEqual(
    calls.map(({ headers }) => headers.get('X-Confirm-Delete-All')),
    ['delete-chosen-data', 'delete-chosen-data']
  );
});

test('deleting forever is sent again after a lost answer, and an answer with a body confirms nothing', async () => {
  answer(dropped, noContent);
  await removeDeletedRecipe(DELETED_ID);
  assert.equal(calls.length, 2);
  answer(text(200, '<html>'));
  assert.match((await failure(emptyDeletedRecipes())).message, /did not confirm/);
});

for (const [name, erase, seconds] of [
  ['all of them may take 90 seconds, and no longer', emptyDeletedRecipes, 90],
  ['one may take 30 seconds, as any request', () => removeDeletedRecipe(DELETED_ID), 30],
]) {
  test(`deleting ${name}`, async (t) => {
    /** The time limit of each attempt, as the browser would keep it. */
    const limits = [];
    t.mock.method(AbortSignal, 'timeout', (ms) => {
      const limit = { ms, controller: new AbortController() };
      limits.push(limit);
      return limit.controller.signal;
    });
    const passed = (ms) => {
      for (const limit of limits) {
        if (limit.ms <= ms) limit.controller.abort(new DOMException('The time is up', 'TimeoutError'));
      }
    };
    const signals = [];
    undoSeam();
    undoSeam = replaceApiDependenciesForTests({
      getToken: async () => 'token',
      retry: {
        fetch: (_url, { signal }) => {
          signals.push(signal);
          return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        },
        sleep: async () => undefined,
        random: () => 0,
      },
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const done = failure(erase());
    await settle();
    passed(seconds * 1000 - 1);
    assert.equal(signals[0].aborted, false);
    passed(seconds * 1000);
    assert.equal(signals[0].aborted, true);
    // It is sent again as after any lost answer; those attempts end the same way.
    for (let i = 0; i < 10; i++) {
      await settle();
      passed(seconds * 1000);
    }
    assert.equal((await done).name, 'RequestTimeoutError');
  });
}

test('an ID that could turn "delete one" into "delete all" is never sent', async () => {
  answer(noContent);
  for (const id of ['', '.', '..', 'r1', `${DELETED_ID}/../x`]) {
    await failure(removeDeletedRecipe(id));
    await failure(restoreDeletedRecipe({ deletedId: id, recipeId: 'r1' }, 'cosmos'));
  }
  assert.deepEqual(sent(), []);
});

test('in the demo and the local preview nothing is sent, not even when it is asked for', async () => {
  answer(() => assert.fail('a request was sent'));
  setCurrentSession({ userId: 'demo-user', provider: 'local-preview', storage: 'browser-local' });
  await failure(listDeletedRecipes());
  await failure(removeDeletedRecipe(DELETED_ID));
  await failure(emptyDeletedRecipes());
  await failure(restoreDeletedRecipe(DELETED, 'cosmos'));
  assert.equal((await failure(restoreDeletedRecipe(DELETED, 'browser-local'))).status, 404);
  assert.deepEqual(sent(), []);
});
