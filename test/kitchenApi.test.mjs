// The meal plan and shopping list API modules: the requests over HTTP, the same rules in
// localStorage, and the checks on everything read from either.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { openMealPlan, openShoppingList, replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { MEAL_PLAN, SHOPPING_LIST } from '../src/utils/kitchenSanitize.ts';

const item = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const entry = (id, fields = {}) => ({ id, date: '2026-12-24', recipeId: 'r1', title: 'Soup', servings: 4, ...fields });

let requests;
let answer;
let restore;

beforeEach(() => {
  requests = [];
  answer = () => new Response('{"items":[]}', { headers: { ETag: '"none"' } });
  restore = replaceKitchenDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: async (url, init) => {
        requests.push({ url, ...init });
        return answer();
      },
      sleep: async () => undefined,
    },
  });
});
afterEach(() => {
  restore();
  localStorage.clear();
});

test('a load is a GET of the document with its version', async () => {
  answer = () => new Response(JSON.stringify({ items: [item('a')] }), { headers: { ETag: '"v1"' } });
  assert.deepEqual(await openShoppingList('cosmos', 'u1').load({}), { value: { items: [item('a')] }, etag: '"v1"' });
  assert.equal(requests[0].url, '/api/shopping-list');
  assert.equal(requests[0].method, 'GET');
  assert.equal(new Headers(requests[0].headers).get('Authorization'), 'Bearer token');
});

test('a save is a PUT of the whole document with If-Match, and gives the stored one back', async () => {
  answer = () => new Response(JSON.stringify({ entries: [entry('a', { title: 'Trimmed' })] }), { headers: { ETag: '"v2"' } });
  const saved = await openMealPlan('cosmos', 'u1').save({ entries: [entry('a')] }, '"none"', {});
  assert.deepEqual(saved, { value: { entries: [entry('a', { title: 'Trimmed' })] }, etag: '"v2"' });
  const [put] = requests;
  assert.equal(put.url, '/api/meal-plan');
  assert.equal(put.method, 'PUT');
  assert.equal(new Headers(put.headers).get('If-Match'), '"none"');
  assert.deepEqual(JSON.parse(put.body), { entries: [entry('a')] });
});

test('only a body small enough for the browser is sent with keepalive, counted in bytes', async () => {
  const list = openShoppingList('cosmos', 'u1');
  await list.save({ items: [item('a')] }, '"v1"', {});
  // 130 texts of 260 two-byte characters: under 64,000 characters, over 64,000 bytes.
  await list.save({ items: Array.from({ length: 130 }, (_, i) => item(`i${i}`, { item: '\u00e9'.repeat(260) })) }, '"v1"', {});
  assert.deepEqual(requests.map((r) => r.keepalive), [true, false]);
  assert.ok(requests[1].body.length < 64_000);
});

test('a long list gets keepalive, and the two documents never have more than the browser allows', async () => {
  const long = { items: Array.from({ length: 300 }, (_, i) => item(`i${i}`, { item: 'x'.repeat(80) })) };
  const plan = (n) => ({ entries: Array.from({ length: n }, (_, i) => entry(`e${i}`, { title: 'y'.repeat(60) })) });
  const list = openShoppingList('cosmos', 'u1');
  const meals = openMealPlan('cosmos', 'u1');
  const said = [];
  const onSend = (outlivesPage) => said.push(outlivesPage);
  const waiting = [];
  answer = () => new Promise((resolve) => waiting.push(resolve));
  const finish = (body) => waiting.shift()(new Response(body, { headers: { ETag: '"v1"' } }));

  const first = list.save(long, '"v1"', { onSend });
  const tooMuch = meals.save(plan(200), '"v1"', { onSend });
  assert.deepEqual(said, [true, false], 'said before anything is awaited, so that a closing page knows it');
  await new Promise(setImmediate);
  const bytes = requests.map((r) => r.body.length);
  assert.ok(bytes[0] > 40_000 && bytes[0] < 64_000 && bytes[0] + bytes[1] > 65_536, String(bytes));
  finish('{"items":[]}');
  finish('{"entries":[]}');
  await Promise.all([first, tooMuch]);

  const again = meals.save(plan(200), '"v1"', { onSend });
  await new Promise(setImmediate);
  finish('nothing that can be read');
  await assert.rejects(again);
  const last = list.save(long, '"v1"', { onSend });
  await new Promise(setImmediate);
  finish('{"items":[]}');
  await last;
  assert.deepEqual(said, [true, false, true, true], 'the room is free again after an answer, and after a failure');
  assert.deepEqual(requests.map((r) => r.keepalive), said);
});

test('a save that must be sent again no longer counts as one that outlives the page', async () => {
  const said = [];
  const answers = [() => Promise.reject(new TypeError('Failed to fetch')), answer];
  answer = () => answers.shift()();
  await openShoppingList('cosmos', 'u1').save({ items: [] }, '"v1"', { onSend: (outlivesPage) => said.push(outlivesPage) });
  assert.deepEqual(said, [true, false]);
});

const HALF = '\ud83c';
const TOMATO = '\ud83c\udf45';

test('half a character is replaced, and a long text is not cut through one', () => {
  const [row] = SHOPPING_LIST.read({
    items: [
      item('a', {
        item: `a${HALF}b`,
        unit: `${'u'.repeat(299)}${TOMATO}`,
        amount: `\udf45${TOMATO}`,
        sources: [`${'s'.repeat(199)}${TOMATO}`, `x${HALF}`],
      }),
    ],
  }).items;
  assert.deepEqual(row, item('a', {
    item: 'a\ufffdb',
    unit: 'u'.repeat(299),
    amount: `\ufffd${TOMATO}`,
    sources: ['s'.repeat(199), 'x\ufffd'],
  }));
  assert.equal(MEAL_PLAN.read({ entries: [entry('a', { title: `Soup ${HALF}` })] }).entries[0].title, 'Soup \ufffd');
});

test('an item of U+0085 only is refused, because the API counts it as blank', () => {
  for (const blank of ['\u0085', ' \u0085\u0085 ', '\ufeff']) {
    assert.match(SHOPPING_LIST.refusal({ items: [item('a', { item: blank })] }), /no name/);
    assert.deepEqual(SHOPPING_LIST.read({ items: [item('a', { item: blank })] }), { items: [] });
  }
});

for (const [name, body, headers] of [
  ['no document', '{"error":"x"}', { ETag: '"v1"' }],
  ['a list instead of an object', '[]', { ETag: '"v1"' }],
  ['null', 'null', { ETag: '"v1"' }],
  ['no version', '{"items":[]}', {}],
  ['a malformed version', '{"items":[]}', { ETag: 'v1' }],
]) {
  test(`an answer with ${name} is an error, not an empty list`, async () => {
    answer = () => new Response(body, { headers });
    await assert.rejects(openShoppingList('cosmos', 'u1').load({}), /cannot be used/);
  });
}

test('unusable items are left out and the rest is bounded', () => {
  const read = SHOPPING_LIST.read({
    items: [
      null,
      7,
      'text',
      [],
      item('ok', { extra: 'x', checked: 'yes', amount: 5 }),
      item('ok', { item: 'the same id again' }),
      item('blank', { item: '  ' }),
      item('bad id!'),
      item('x'.repeat(101)),
      { id: 'no-fields' },
      item('long', { item: 'i'.repeat(999), unit: 'u'.repeat(999), amount: 'a'.repeat(999), sources: Array(50).fill('s'.repeat(999)) }),
      item('sources', { sources: ['Soup', 3, null, ''] }),
      item('sources2', { sources: 'Soup' }),
    ],
  });
  assert.deepEqual(read.items.map((i) => i.id), ['ok', 'long', 'sources', 'sources2']);
  assert.deepEqual(read.items[0], item('ok'));
  const { item: text, unit, amount, sources } = read.items[1];
  assert.deepEqual([text.length, unit.length, amount.length, sources.length, sources[0].length], [300, 300, 300, 10, 200]);
  assert.deepEqual(read.items[2].sources, ['Soup']);
  assert.deepEqual(read.items[3].sources, []);
  assert.equal(SHOPPING_LIST.read({ items: Array.from({ length: 5000 }, (_, i) => item(`i${i}`)) }).items.length, 300);
});

test('unusable plan entries are left out', () => {
  const read = MEAL_PLAN.read({
    entries: [
      entry('ok'),
      entry('leap', { date: '2025-02-29' }),
      entry('time', { date: '2026-12-24T00:00:00Z' }),
      entry('none', { date: null }),
      entry('zero', { servings: 0 }),
      entry('half', { servings: 1.5 }),
      entry('many', { servings: 101 }),
      entry('year0', { date: '0000-01-01' }),
      entry('recipe2', { recipeId: 'r 1' }),
      entry('text', { servings: '4' }),
      entry('recipe', { recipeId: '' }),
      entry('__proto__'),
      entry('long', { title: 't'.repeat(999) }),
    ],
  });
  assert.deepEqual(read.entries.map((e) => e.id), ['ok', '__proto__', 'long']);
  assert.equal(read.entries[2].title.length, 200);
  assert.equal(MEAL_PLAN.read({ entries: Array.from({ length: 999 }, (_, i) => entry(`e${i}`)) }).entries.length, 200);
});

test('a document over a limit is refused with the reason', () => {
  const list = (...items) => SHOPPING_LIST.refusal({ items });
  assert.equal(list(item('a')), null);
  assert.match(SHOPPING_LIST.refusal({ items: Array.from({ length: 301 }, (_, i) => item(`i${i}`)) }), /300 items/);
  assert.match(list(item('a'), item('a')), /twice/);
  assert.match(list(item('a', { item: ' ' })), /no name/);
  assert.match(list(item('a', { item: 'x'.repeat(301) })), /300 characters/);
  assert.match(list(item('a', { amount: 'x'.repeat(301) })), /amount/);
  assert.match(list(item('a', { unit: 'x'.repeat(301) })), /unit/);
  assert.match(list(item('a', { sources: Array(11).fill('Soup') })), /10 recipes/);
  assert.match(MEAL_PLAN.refusal({ entries: Array.from({ length: 201 }, (_, i) => entry(`e${i}`)) }), /200 recipes/);
  assert.match(MEAL_PLAN.refusal({ entries: [entry('a', { servings: 101 })] }), /1 to 100/);
});

test('browser-only documents have a key per document and user, and send nothing', async () => {
  const mine = openShoppingList('browser-local', 'demo-user');
  assert.deepEqual(await mine.load({}), { value: { items: [] }, etag: '"none"' });
  await mine.save({ items: [item('a')] }, '"none"', {});
  await openMealPlan('browser-local', 'demo-user').save({ entries: [entry('e')] }, '"none"', {});
  assert.deepEqual((await openShoppingList('browser-local', 'other').load({})).value, { items: [] });
  assert.deepEqual((await mine.load({})).value, { items: [item('a')] });
  assert.equal(localStorage.length, 2);
  mine.forget();
  assert.deepEqual((await mine.load({})).value, { items: [] });
  assert.equal(localStorage.length, 1, 'the meal plan is still there');
  assert.equal(requests.length, 0);
});

test('a browser-only save of an older version is refused, as by the API', async () => {
  const list = openShoppingList('browser-local', 'u1');
  const { etag } = await list.save({ items: [item('a')] }, '"none"', {});
  await assert.rejects(list.save({ items: [] }, '"none"', {}), { name: 'ApiError', status: 412 });
  await list.save({ items: [item('b')] }, etag, {});
  await assert.rejects(list.save({ items: [] }, etag, {}), { status: 412 });
  await assert.rejects(list.save({ items: [item('b', { item: '' })] }, etag, {}), { status: 400 });
  assert.deepEqual((await list.load({})).value, { items: [item('b')] });
});

for (const junk of ['', '{', 'null', '[]', '{"items":7}', `"${'x'.repeat(2_000_001)}"`]) {
  test(`stored junk (${junk.slice(0, 12)}) counts as empty and can be replaced`, async () => {
    const list = openShoppingList('browser-local', 'u1');
    await list.save({ items: [] }, '"none"', {});
    localStorage.setItem(localStorage.key(0), junk);
    const { value, etag } = await list.load({});
    assert.deepEqual(value, { items: [] });
    await list.save({ items: [item('a')] }, etag, {});
    assert.deepEqual((await list.load({})).value, { items: [item('a')] });
  });
}
