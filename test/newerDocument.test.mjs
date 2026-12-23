// A meal plan or shopping list that a later version of the app stored, opened by this one: what
// this version does not know goes back unchanged, and a document it cannot hold is never saved over.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { openMealPlan, openShoppingList, replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { localDeleteAllMyData } from '../src/api/recipesLocal.ts';
import { UserDocumentStore } from '../src/api/userDocumentStore.ts';
import { useKitchen } from '../src/hooks/useKitchen.ts';
import { deleteWithDocuments } from '../src/hooks/useUserDocument.ts';
import { changeEntry } from '../src/utils/mealPlan.ts';
import { addItem, removeItems, setChecked } from '../src/utils/shoppingList.ts';

const item = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const entry = (id, fields = {}) => ({ id, date: '2026-12-24', recipeId: 'r1', title: 'Soup', servings: 4, ...fields });
const items = (count) => Array.from({ length: count }, (_, i) => item(`i${i}`));

const WHAT_TO_DO =
  'Reload the whole page in your browser, not only the shopping list, to get the newest version of the app. If you still see this, try again later. Only as a last resort, delete your shopping list under Account to start a new one: everything in it is lost, including what this page cannot show.';
const LIST_NOT_SHOWN = `This page cannot show all of your shopping list, so changes to it will not be saved. ${WHAT_TO_DO}`;
const LIST_NOT_SAVED = `Your last changes to the shopping list are not saved. This page cannot show all of it. ${WHAT_TO_DO}`;

/** The stored body as text, so that a test can hold what no object literal can (__proto__). */
let stored;
let version;
let puts;
let restore;
const realError = console.error;

const etag = () => `"v${version}"`;
const anotherDeviceSaves = (body) => {
  stored = typeof body === 'string' ? body : JSON.stringify(body);
  version += 1;
};

beforeEach(() => {
  version = 0;
  puts = [];
  anotherDeviceSaves({ items: [] });
  console.error = () => undefined; // A save that is refused is logged by design.
  restore = replaceKitchenDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: async (_url, init) => {
        if (init.method === 'PUT') {
          if (new Headers(init.headers).get('If-Match') !== etag()) {
            return new Response('{"error":"Changed since."}', { status: 412, headers: { ETag: etag() } });
          }
          puts.push(init.body);
          anotherDeviceSaves(init.body);
        }
        return new Response(stored, { headers: { ETag: etag() } });
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  });
});
afterEach(() => {
  cleanup();
  restore();
  setCurrentSession(null);
  localStorage.clear();
  console.error = realError;
});

async function opened(api) {
  const store = new UserDocumentStore(api, () => true, () => undefined);
  store.need();
  await store.saveNow(1_000);
  return store;
}
const openList = () => opened(openShoppingList('cosmos', 'u1'));
const problemOf = (store) => store.getSnapshot().problem;

async function saves(store, change) {
  store.update(change);
  return await store.saveNow(1_000);
}

test('more items than this version can hold are not saved over, and the user is told before a change', async () => {
  anotherDeviceSaves({ items: items(350) });
  const before = stored;
  const store = await openList();
  assert.equal(store.getSnapshot().value.items.length, 300, 'what can be read is still shown');
  assert.equal(problemOf(store), LIST_NOT_SHOWN);
  assert.equal(await saves(store, setChecked(['i0'], true)), false);
  assert.equal(stored, before);
  assert.deepEqual(puts, []);
  assert.equal(problemOf(store), LIST_NOT_SAVED);
  assert.equal(store.getSnapshot().saving, true, 'the change is kept, so leaving the page asks');
});

test('the same for the meal plan', async () => {
  anotherDeviceSaves({ entries: Array.from({ length: 201 }, (_, i) => entry(`e${i}`)) });
  const store = await opened(openMealPlan('cosmos', 'u1'));
  assert.match(problemOf(store), /^This page cannot show all of your meal plan, /);
  assert.equal(await saves(store, (plan) => changeEntry(plan, 'e0', undefined, 6)), false);
  assert.deepEqual(puts, []);
});

test('a planned recipe whose title is a number is not saved over', async () => {
  anotherDeviceSaves({ entries: [entry('e', { title: 1984 })] });
  const store = await opened(openMealPlan('cosmos', 'u1'));
  assert.equal(await saves(store, (plan) => changeEntry(plan, 'e', undefined, 6)), false);
  assert.deepEqual(puts, []);
});

test('browser-only: after a damaged row, deleting the list starts a new one, as the message says', async () => {
  const api = openShoppingList('browser-local', 'u1');
  await api.save({ items: [] }, '"none"', {});
  const key = localStorage.key(0);
  localStorage.setItem(key, JSON.stringify({ items: [item('a'), 7] }));
  const store = await opened(api);
  assert.equal(await saves(store, setChecked(['a'], true)), false);
  assert.equal(problemOf(store), LIST_NOT_SAVED);
  await deleteWithDocuments([store], async () => localDeleteAllMyData(['shoppingList']));
  assert.equal(problemOf(store), null);
  assert.equal(await saves(store, addItem(item('b'))), true);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), { items: [item('b')] });
});

for (const [name, row] of [
  ['a row this version cannot use', item('a b')],
  ['a second row with the same id', item('ok')],
  ['no row at all', 7],
  ['a longer text', item('long', { item: 'x'.repeat(301) })],
  ['more sources', item('many', { sources: Array(11).fill('Soup') })],
  ['a longer source', item('source', { sources: ['s'.repeat(201)] })],
  ['a source of another type', item('typed', { sources: [{ title: 'Soup' }] })],
  ['a number as a source', item('number', { sources: ['Soup', 3] })],
  ['a number in place of a text', item('two', { amount: 2 })],
  ['true in place of a text', item('true', { unit: true })],
  ['a list in place of a text', item('list', { amount: ['1', '2'] })],
  ['an object in place of a text', item('object', { unit: { name: 'cup' } })],
  ['a new field that holds an object', item('nested', { aisle: { name: 'Dairy' } })],
  ['a new field that is too large', item('large', { note: 'x'.repeat(5_000) })],
]) {
  test(`${name}: nothing is saved over it`, async () => {
    anotherDeviceSaves({ items: [item('ok'), row] });
    const store = await openList();
    assert.equal(store.getSnapshot().value.items[0].id, 'ok');
    assert.equal(await saves(store, setChecked(['ok'], true)), false);
    assert.deepEqual(puts, []);
    assert.equal(problemOf(store), LIST_NOT_SAVED);
  });
}

test('what holds nothing is no loss: a missing or empty field, a blank source, half a character', async () => {
  anotherDeviceSaves({
    items: [{ id: 'a', item: 'eggs', unit: null }, item('b', { item: 'x\ud83c', sources: [' ', 'Soup'] })],
  });
  const store = await openList();
  assert.equal(problemOf(store), null);
  assert.equal(await saves(store, setChecked(['a'], true)), true);
  assert.equal(puts.length, 1);
});

test('fields this version does not know go back unchanged, and no view gets them', async () => {
  const milk = { aisle: 'Dairy', price: 1.25, shops: ['A', 'B'], due: null };
  anotherDeviceSaves({ sorted: true, items: [item('milk', milk), item('eggs', { aisle: 'Dairy' }), item('tea')] });
  const store = await openList();
  assert.equal(problemOf(store), null);
  assert.deepEqual(store.getSnapshot().value.items[0], item('milk'));

  assert.equal(await saves(store, setChecked(['milk'], true)), true);
  store.update(removeItems(['eggs']));
  assert.equal(await saves(store, addItem(item('jam'))), true);
  assert.equal(puts.length, 2);
  assert.deepEqual(JSON.parse(stored), {
    sorted: true,
    items: [item('milk', { ...milk, checked: true }), item('tea'), item('jam')],
  });
});

test('after a conflict the fields of the newest version go back, not those read before', async () => {
  anotherDeviceSaves({ items: [item('milk', { aisle: 'Dairy' })] });
  const store = await openList();
  anotherDeviceSaves({ items: [item('milk', { aisle: 'Fridge' }), item('tea', { aisle: 'Dry' })] });
  assert.equal(await saves(store, setChecked(['milk'], true)), true);
  assert.deepEqual(JSON.parse(stored).items, [
    item('milk', { checked: true, aisle: 'Fridge' }),
    item('tea', { aisle: 'Dry' }),
  ]);
});

test('a conflict with a version this one cannot hold keeps the change unsaved, until it can be read again', async () => {
  const store = await openList();
  anotherDeviceSaves({ items: [...items(2), item('new', { aisle: { name: 'Dairy' } })] });
  assert.equal(await saves(store, addItem(item('mine'))), false);
  assert.deepEqual(puts, []);
  assert.equal(problemOf(store), LIST_NOT_SAVED);

  anotherDeviceSaves({ items: items(2) });
  store.reload();
  assert.equal(await store.saveNow(1_000), true);
  assert.equal(problemOf(store), null);
  assert.deepEqual(JSON.parse(stored).items.map(({ id }) => id), ['i0', 'i1', 'mine']);
});

test('a deleted document leaves nothing behind for the next one', async () => {
  anotherDeviceSaves({ sorted: true, items: items(350) });
  const store = await openList();
  store.clear();
  assert.equal(problemOf(store), null);
  version = 'none';
  stored = '{"items":[]}';
  store.reload();
  assert.equal(await saves(store, addItem(item('a'))), true);
  assert.deepEqual(JSON.parse(stored), { items: [item('a')] });
});

const HOSTILE = '"__proto__":"polluted"';
for (const [name, body] of [
  ['__proto__ in a row', `{"items":[{"id":"a","item":"a",${HOSTILE}}]}`],
  ['__proto__ in the document', `{${HOSTILE},"items":[{"id":"a","item":"a"}]}`],
  ['an object as __proto__', '{"items":[{"id":"a","item":"a","__proto__":{"polluted":true}}]}'],
  ['constructor', '{"items":[{"id":"a","item":"a","constructor":"x"}]}'],
  ['toString', '{"items":[{"id":"a","item":"a","toString":"x"}]}'],
  ['a number that JSON cannot give back', '{"items":[{"id":"a","item":"a","big":1e999}]}'],
  ['a number that would be rounded', '{"items":[{"id":"a","item":"a","big":12345678901234567891}]}'],
  ['deep nesting', `{"items":[{"id":"a","item":"a","deep":${'['.repeat(20_000)}${']'.repeat(20_000)}}]}`],
]) {
  test(`hostile data is neither carried nor saved over: ${name}`, async () => {
    anotherDeviceSaves(body);
    const store = await openList();
    const [row] = store.getSnapshot().value.items;
    assert.deepEqual(row, item('a'));
    assert.equal(Object.getPrototypeOf(row), Object.prototype);
    assert.equal(await saves(store, setChecked(['a'], true)), false);
    assert.equal(stored, body);
    assert.equal({}.polluted, undefined);
  });
}

test('a row with a hostile id gets its own fields and no others', async () => {
  anotherDeviceSaves({ items: [item('__proto__', { aisle: 'X' }), item('constructor'), item('b')] });
  const store = await openList();
  assert.equal(await saves(store, setChecked(['constructor'], true)), true);
  assert.deepEqual(JSON.parse(stored).items, [
    item('__proto__', { aisle: 'X' }),
    item('constructor', { checked: true }),
    item('b'),
  ]);
});

test('browser-only: unknown fields stay in storage, and a list that is too long is not saved over', async () => {
  const api = openShoppingList('browser-local', 'u1');
  await api.save({ items: [] }, '"none"', {});
  const key = localStorage.key(0);
  localStorage.setItem(key, JSON.stringify({ items: [item('a', { aisle: 'Dairy' })] }));
  const store = await opened(api);
  assert.equal(await saves(store, setChecked(['a'], true)), true);
  assert.equal(await saves(store, addItem(item('b'))), true, 'also after its own save');
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), {
    items: [item('a', { aisle: 'Dairy', checked: true }), item('b')],
  });

  const tooLong = JSON.stringify({ items: [item('b'), ...items(349)] });
  localStorage.setItem(key, tooLong);
  assert.equal(await saves(store, setChecked(['b'], true)), false);
  assert.equal(localStorage.getItem(key), tooLong);
  assert.equal(problemOf(store), LIST_NOT_SAVED);
});

for (const [when, wait] of [
  ['before its save was due', 0],
  ['after its save was due', 1_200],
]) {
  test(`a recipe added to a list that loads ${when}, and cannot be saved, is not called added`, async () => {
    anotherDeviceSaves({ items: [item('new', { aisle: { name: 'Dairy' } })] });
    const session = {
      userId: 'u1', storage: 'cosmos', displayName: 'u1', email: '', provider: 'entra-external-id', tokenExpiresAt: null,
    };
    setCurrentSession(session);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    restore();
    restore = replaceKitchenDependenciesForTests({
      getToken: async () => 'token',
      retry: {
        fetch: async () => {
          await gate;
          return new Response(stored, { headers: { ETag: etag() } });
        },
        sleep: async () => undefined,
      },
    });
    const auth = { session, isDemo: false, captureSession: () => () => true, expireSession: () => undefined };
    const recipe = { id: 'r1', title: 'Soup', servings: 2, ingredients: [{ id: 'i', amount: '1', unit: '', item: 'leek' }] };
    const recipes = [recipe];
    const told = [];
    const notify = (message) => told.push(message);
    const { result } = renderHook(() => useKitchen({ auth, view: 'recipes', recipes, formOpen: false, notify }));
    act(() => result.current.addRecipe(recipe, 2));
    await act(() => new Promise((resolve) => setTimeout(resolve, wait)));
    await act(async () => release());
    await waitFor(() => assert.equal(told.at(-1), LIST_NOT_SAVED), { timeout: 3_000 });
    assert.deepEqual(told.filter((message) => message.startsWith('Added')), []);
  });
}
