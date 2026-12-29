// The shopping list without a 'Done' section: a checked row stays one row in its place, and rows
// move up and down. Both changes can be applied again, also after another device changed the list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KITCHEN_LIMITS } from '../src/types/kitchen.ts';
import { checkRow, moveRowBefore, removeItems, setChecked, shoppingRows } from '../src/utils/shoppingList.ts';

const line = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const storedIds = (list) => list.items.map((item) => item.id);
/** What the screen says, a row a line: '3 onions', and 'x 3 onions' when checked. */
const shown = (list) =>
  shoppingRows(list).map(({ item }) => [item.checked ? 'x' : '', item.amount, item.unit, item.item].filter(Boolean).join(' '));
const rowOf = (list, id) => shoppingRows(list).find((row) => row.ids.includes(id));

function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

/** Onions on two lines that are apart, between other things. */
const onions = () =>
  deepFreeze({
    items: [
      line('milk'),
      line('o1', { amount: '1', item: 'onion', sources: ['Soup'] }),
      line('salt'),
      line('o2', { amount: '2', item: 'onions', sources: ['Stew'] }),
      line('rice'),
    ],
  });

test('checking a row of several lines leaves one checked row in its place', () => {
  const start = onions();
  assert.deepEqual(shown(start), ['milk', '3 onions', 'salt', 'rice']);
  // Why checkRow is there: the plain change makes two rows of it, one of them further down.
  assert.deepEqual(shown(setChecked(['o1', 'o2'], true)(start)), ['milk', 'x 1 onion', 'salt', 'x 2 onions', 'rice']);

  const checked = checkRow(rowOf(start, 'o1'), true)(start);
  assert.deepEqual(shown(checked), ['milk', 'x 3 onions', 'salt', 'rice']);
  assert.deepEqual(storedIds(checked), ['milk', 'o1', 'salt', 'rice']);
  assert.deepEqual(checked.items[1], { id: 'o1', amount: '3', unit: '', item: 'onions', checked: true, sources: ['Soup', 'Stew'] });
  // The other lines are the same ones, untouched.
  for (const at of [0, 2]) assert.equal(checked.items[at], start.items[at]);
  assert.equal(checked.items[3], start.items[4]);
});

test('checking a row with a unit keeps the total it showed', () => {
  const start = deepFreeze({
    items: [line('a', { amount: '1', unit: 'cup', item: 'oil' }), line('salt'), line('b', { amount: '1', unit: 'tsp', item: 'oil' })],
  });
  assert.deepEqual(shown(start), ['1 cup + 1 tsp oil', 'salt']);
  const checked = checkRow(rowOf(start, 'a'), true)(start);
  assert.deepEqual(shown(checked), ['x 1 cup + 1 tsp oil', 'salt']);
  assert.deepEqual(storedIds(checked), ['a', 'salt']);
});

test('a row of one line is checked and unchecked like setChecked does it', () => {
  const start = deepFreeze({ items: [line('milk', { amount: '1', unit: 'l', sources: ['Soup'] }), line('salt')] });
  const row = rowOf(start, 'milk');
  const checked = checkRow(row, true)(start);
  assert.deepEqual(checked, setChecked(['milk'], true)(start));
  assert.equal(checked.items[0].checked, true);
  assert.equal(checked.items[1].checked, false);

  const again = checkRow(rowOf(checked, 'milk'), false)(checked);
  assert.deepEqual(again, start);
});

test('unchecking leaves every line of the row there, unchecked', () => {
  // 'salt' twice has no amount, so it is one row when checked too.
  const start = deepFreeze({
    items: [line('s1', { item: 'salt', checked: true }), line('milk', { checked: true }), line('s2', { item: 'salt', checked: true })],
  });
  const row = rowOf(start, 's1');
  assert.deepEqual(row.ids, ['s1', 's2']);
  const unchecked = checkRow(row, false)(start);
  assert.deepEqual(unchecked, setChecked(['s1', 's2'], false)(start));
  assert.deepEqual(storedIds(unchecked), ['s1', 'milk', 's2']);
  assert.deepEqual(unchecked.items.map((item) => item.checked), [false, true, false]);
});

test('checking a row twice gives the same list as once', () => {
  const start = onions();
  const change = checkRow(rowOf(start, 'o1'), true);
  const once = change(start);
  assert.deepEqual(change(once), once);
  assert.deepEqual(change(change(once)), once);

  const single = checkRow(rowOf(start, 'milk'), true);
  assert.deepEqual(single(single(start)), single(start));
  const off = checkRow(rowOf(once, 'o1'), false);
  assert.deepEqual(off(off(once)), off(once));
});

test('a checked row is checked off whole when one of its lines was removed on another device', () => {
  const start = onions();
  const change = checkRow(rowOf(start, 'o1'), true);

  // Only one line is left: it is checked as it is, and nothing comes back.
  const firstGone = change(removeItems(['o1'])(start));
  assert.deepEqual(storedIds(firstGone), ['milk', 'salt', 'o2', 'rice']);
  assert.deepEqual(shown(firstGone), ['milk', 'salt', 'x 2 onions', 'rice']);
  const secondGone = change(removeItems(['o2'])(start));
  assert.deepEqual(shown(secondGone), ['milk', 'x 1 onion', 'salt', 'rice']);

  // Two of three are left: one line, on the first of them.
  const three = deepFreeze({ items: [...start.items, line('o3', { amount: '3', item: 'onions', sources: ['Pie'] })] });
  const row = rowOf(three, 'o1');
  assert.deepEqual(row.ids, ['o1', 'o2', 'o3']);
  const left = checkRow(row, true)(removeItems(['o1'])(three));
  assert.deepEqual(storedIds(left), ['milk', 'salt', 'o2', 'rice']);
  assert.equal(left.items[2].checked, true);
  assert.equal(left.items[2].amount, '6', 'the total that was ticked');
  assert.deepEqual(left.items[2].sources, ['Stew', 'Pie']);
  assert.equal(shoppingRows(left).length, 4);
});

test('a row with none of its lines left changes nothing', () => {
  const start = onions();
  const gone = removeItems(['o1', 'o2'])(start);
  assert.equal(checkRow(rowOf(start, 'o1'), true)(gone), gone);
  assert.equal(checkRow(rowOf(start, 'o1'), false)(gone), gone);
  const noMilk = removeItems(['milk'])(start);
  assert.equal(checkRow(rowOf(start, 'milk'), true)(noMilk), noMilk);
});

test('a line another device added since is not checked with the row', () => {
  const start = onions();
  const change = checkRow(rowOf(start, 'o1'), true);
  const added = deepFreeze({ items: [...start.items, line('o9', { amount: '4', item: 'onions', sources: ['Pie'] })] });
  const checked = change(added);
  assert.deepEqual(shown(checked), ['milk', 'x 3 onions', 'salt', 'rice', '4 onions']);
  assert.equal(checked.items.at(-1), added.items.at(-1));
  assert.deepEqual(checked.items[1].sources, ['Soup', 'Stew']);
  assert.deepEqual(change(checked), checked);
});

test('a checked row keeps at most the limit of recipes, each once', () => {
  const names = (from, count) => Array.from({ length: count }, (_, index) => `Recipe ${from + index}`);
  const start = deepFreeze({
    items: [
      line('a', { amount: '1', item: 'egg', sources: names(0, 7) }),
      line('b', { amount: '1', item: 'egg', sources: names(5, 7) }),
    ],
  });
  const checked = checkRow(rowOf(start, 'a'), true)(start);
  assert.equal(checked.items.length, 1);
  // 12 different names of 14: the first ten, in the order they came.
  assert.deepEqual(checked.items[0].sources, names(0, KITCHEN_LIMITS.sources));
  assert.equal(KITCHEN_LIMITS.sources, 10);
});

test('checking with ids that are not on the list, or none, changes nothing', () => {
  const start = onions();
  const item = line('ghost', { amount: '9', item: 'ghosts' });
  for (const ids of [[], ['ghost'], ['ghost', 'other'], ['__proto__', 'constructor']]) {
    for (const checked of [true, false]) {
      assert.equal(checkRow({ ids, item }, checked)(start), start, `${JSON.stringify(ids)} ${checked}`);
    }
  }
  // One real line among them is a row of one line: it is checked and keeps what it says.
  const mixed = checkRow({ ids: ['ghost', 'salt', 'salt'], item }, true)(start);
  assert.deepEqual(shown(mixed), ['milk', '3 onions', 'x salt', 'rice']);
  assert.deepEqual(storedIds(mixed), storedIds(start));
});

/** Rows of several lines that are apart, a checked row, and a checked line of a thing that is also still to buy. */
const mixedList = () =>
  deepFreeze({
    items: [
      line('o1', { amount: '1', item: 'onion' }),
      line('milk', { amount: '1', unit: 'l', checked: true }),
      line('r1', { amount: '1', unit: 'cup', item: 'rice' }),
      line('o2', { amount: '2', item: 'onions' }),
      line('salt'),
      line('r2', { amount: '1', unit: 'cup', item: 'rice' }),
      line('oDone', { amount: '5', item: 'onions', checked: true }),
      line('r3', { amount: '2', unit: 'cups', item: 'rice' }),
      line('eggs', { amount: '6' }),
    ],
  });
const MIXED_ROWS = ['3 onions', 'x 1 l milk', '4 cups rice', 'salt', 'x 5 onions', '6 eggs'];

const swapped = (rows, upper) => rows.map((row, at) => (at === upper ? rows[upper + 1] : at === upper + 1 ? rows[upper] : row));
const sameLines = (list) => [...list.items].sort((a, b) => a.id.localeCompare(b.id));

test('moving a row up swaps it with the row above and leaves every other row where it was', () => {
  const start = mixedList();
  assert.deepEqual(shown(start), MIXED_ROWS);
  const rows = shoppingRows(start);
  for (let at = 1; at < rows.length; at++) {
    const moved = moveRowBefore(rows[at].ids, rows[at - 1].ids)(start);
    assert.deepEqual(shown(moved), swapped(MIXED_ROWS, at - 1), `row ${at} up`);
    // The same lines, none changed, lost or doubled.
    assert.deepEqual(sameLines(moved), sameLines(start), `row ${at} up`);
  }
});

test('moving a row down swaps it with the row below and leaves every other row where it was', () => {
  const start = mixedList();
  const rows = shoppingRows(start);
  for (let at = 0; at < rows.length - 1; at++) {
    const moved = moveRowBefore(rows[at + 1].ids, rows[at].ids)(start);
    assert.deepEqual(shown(moved), swapped(MIXED_ROWS, at), `row ${at} down`);
    assert.deepEqual(sameLines(moved), sameLines(start), `row ${at} down`);
  }
});

test('a row can be moved all the way up and all the way down, one step at a time', () => {
  let list = mixedList();
  // Rice, of three lines, from the third place to the first.
  for (const expected of [
    ['3 onions', '4 cups rice', 'x 1 l milk', 'salt', 'x 5 onions', '6 eggs'],
    ['4 cups rice', '3 onions', 'x 1 l milk', 'salt', 'x 5 onions', '6 eggs'],
  ]) {
    const rows = shoppingRows(list);
    const at = rows.findIndex((row) => row.ids.includes('r1'));
    list = moveRowBefore(rows[at].ids, rows[at - 1].ids)(list);
    assert.deepEqual(shown(list), expected);
  }
  // The checked milk, from the third place to the last.
  for (const expected of [
    ['4 cups rice', '3 onions', 'salt', 'x 1 l milk', 'x 5 onions', '6 eggs'],
    ['4 cups rice', '3 onions', 'salt', 'x 5 onions', 'x 1 l milk', '6 eggs'],
    ['4 cups rice', '3 onions', 'salt', 'x 5 onions', '6 eggs', 'x 1 l milk'],
  ]) {
    const rows = shoppingRows(list);
    const at = rows.findIndex((row) => row.ids.includes('milk'));
    list = moveRowBefore(rows[at + 1].ids, rows[at].ids)(list);
    assert.deepEqual(shown(list), expected);
  }
  assert.deepEqual(sameLines(list), sameLines(mixedList()));
});

test('the moved lines keep their own order and go right before the first line of the other row', () => {
  const start = mixedList();
  // Rice (r1, r2, r3) above the checked milk.
  const up = moveRowBefore(['r1', 'r2', 'r3'], ['milk'])(start);
  assert.deepEqual(storedIds(up), ['o1', 'r1', 'r2', 'r3', 'milk', 'o2', 'salt', 'oDone', 'eggs']);
  // The order the ids are given in does not matter: the list's own order is kept.
  assert.deepEqual(storedIds(moveRowBefore(['r3', 'r1', 'r2'], ['milk'])(start)), storedIds(up));
  // Before the first line of the other row that is in the list, whichever id is named first.
  const overOnions = moveRowBefore(['salt'], ['o2', 'o1'])(start);
  assert.deepEqual(storedIds(overOnions), ['salt', 'o1', 'milk', 'r1', 'o2', 'r2', 'oDone', 'r3', 'eggs']);
  // Every line is the stored one, not a copy.
  for (const item of up.items) assert.equal(item, start.items.find((other) => other.id === item.id));
});

test('moving twice gives the same list as once', () => {
  const start = mixedList();
  for (const [ids, beforeIds] of [
    [['r1', 'r2', 'r3'], ['milk']],
    [['salt'], ['o1', 'o2']],
    [['eggs'], ['oDone']],
    [['o1', 'o2'], ['eggs']],
  ]) {
    const change = moveRowBefore(ids, beforeIds);
    const once = change(start);
    assert.notDeepEqual(storedIds(once), storedIds(start));
    // The same object: nothing is saved the second time.
    assert.equal(change(once), once);
  }
});

test('a move that has no place to go to changes nothing', () => {
  const start = mixedList();
  const unchanged = [
    ['the row is already right above', ['milk'], ['r1', 'r2', 'r3']],
    ['the row is already right above, with its lines together', ['salt'], ['r2']],
    ['the row to move is gone', ['ghost'], ['milk']],
    ['the row to move before is gone', ['milk'], ['ghost']],
    ['no ids to move', [], ['milk']],
    ['no ids to move before', ['milk'], []],
    ['nothing at all', [], []],
    ['a row before itself', ['salt'], ['salt']],
    ['one id in both', ['r1', 'r2', 'r3'], ['milk', 'r2']],
    ['one id in both, with a ghost', ['ghost', 'eggs'], ['eggs', 'o1']],
    ['names of object properties', ['__proto__'], ['constructor']],
  ];
  for (const [name, ids, beforeIds] of unchanged) {
    assert.equal(moveRowBefore(ids, beforeIds)(start), start, name);
  }
  assert.equal(moveRowBefore(['milk'], ['salt'])({ items: [] }).items.length, 0);
});

test('ids that are not on the list, or given twice, move nothing else and double nothing', () => {
  const start = mixedList();
  const moved = moveRowBefore(['ghost', 'eggs', 'eggs', 'salt', 'eggs'], ['phantom', 'o1', 'o1'])(start);
  assert.deepEqual(storedIds(moved), ['salt', 'eggs', 'o1', 'milk', 'r1', 'o2', 'r2', 'oDone', 'r3']);
  assert.deepEqual(sameLines(moved), sameLines(start));
});

test('a move still works when a line was removed on another device', () => {
  const start = mixedList();
  const riceUp = moveRowBefore(['r1', 'r2', 'r3'], ['milk']);
  // One of the moved row's lines is gone: the others still go.
  const lessRice = riceUp(removeItems(['r1'])(start));
  assert.deepEqual(storedIds(lessRice), ['o1', 'r2', 'r3', 'milk', 'o2', 'salt', 'oDone', 'eggs']);
  assert.deepEqual(shown(lessRice), ['3 onions', '3 cups rice', 'x 1 l milk', 'salt', 'x 5 onions', '6 eggs']);

  // The other row's first line is gone: before the first one that is left.
  const saltUp = moveRowBefore(['salt'], ['r1', 'r2', 'r3']);
  const lessBefore = saltUp(removeItems(['r1'])(start));
  assert.deepEqual(storedIds(lessBefore), ['o1', 'milk', 'o2', 'salt', 'r2', 'oDone', 'r3', 'eggs']);
  assert.deepEqual(shown(lessBefore), ['3 onions', 'x 1 l milk', 'salt', '3 cups rice', 'x 5 onions', '6 eggs']);

  // Either row gone altogether: nothing to do.
  const noRice = removeItems(['r1', 'r2', 'r3'])(start);
  assert.equal(riceUp(noRice), noRice);
  assert.equal(saltUp(noRice), noRice);
});

test('a line another device added since stays where it is when a row moves', () => {
  const start = mixedList();
  const added = deepFreeze({
    items: [...start.items, line('r9', { amount: '1', unit: 'cup', item: 'rice' }), line('tea')],
  });
  const moved = moveRowBefore(['r1', 'r2', 'r3'], ['milk'])(added);
  assert.deepEqual(storedIds(moved), ['o1', 'r1', 'r2', 'r3', 'milk', 'o2', 'salt', 'oDone', 'eggs', 'r9', 'tea']);
  // It is the same thing, so the row says one cup more, in the place it was moved to.
  assert.deepEqual(shown(moved), ['3 onions', '5 cups rice', 'x 1 l milk', 'salt', 'x 5 onions', '6 eggs', 'tea']);
});

test('a row that was checked with checkRow moves like any other and stays checked', () => {
  const start = onions();
  const checked = checkRow(rowOf(start, 'o1'), true)(start);
  const rows = shoppingRows(checked);
  assert.deepEqual(shown(checked), ['milk', 'x 3 onions', 'salt', 'rice']);
  const down = moveRowBefore(rows[2].ids, rows[1].ids)(checked);
  assert.deepEqual(shown(down), ['milk', 'salt', 'x 3 onions', 'rice']);
  const up = moveRowBefore(rows[1].ids, rows[0].ids)(checked);
  assert.deepEqual(shown(up), ['x 3 onions', 'milk', 'salt', 'rice']);
  // Unchecked again, it is still there, with what it said.
  assert.deepEqual(shown(checkRow(rowOf(up, 'o1'), false)(up)), ['3 onions', 'milk', 'salt', 'rice']);
});
