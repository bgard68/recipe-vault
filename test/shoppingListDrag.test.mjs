// Dragging the shopping list's rows by their grips: where a row lands and what is stored, every way
// a drag can end without a drop, and the tap that shows the arrows. The browser's part (scrolling
// the page at its edges, what is in view) is in e2e/shoppingListDrag.spec.ts.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { ShoppingListView } from '../src/components/ShoppingListView.tsx';
import { moveRowToEnd } from '../src/utils/shoppingList.ts';

// The DOM here has no layout, so the rows get one: right under each other from the top of the list,
// a row with an open form higher than the others. The list starts at LIST_TOP on the screen.
const LIST_TOP = 100;
const ROW = 60;
const FORM_ROW = 200;
const rows = () => [...document.querySelectorAll('.shopping-lines > li')];
const heightOf = (row) => (row.querySelector('form') ? FORM_ROW : ROW);
const topOf = (row) => rows().slice(0, rows().indexOf(row)).reduce((top, above) => top + heightOf(above), 0);
const middleOf = (row) => topOf(row) + heightOf(row) / 2;
const isRow = (el) => el.matches('.shopping-lines > li');
const isList = (el) => el.classList.contains('shopping-lines');
const listHeight = () => rows().reduce((sum, row) => sum + heightOf(row), 0);

// Replaced for this whole file, which runs in a process of its own.
Object.defineProperties(HTMLElement.prototype, {
  offsetTop: { get() { return isRow(this) ? topOf(this) : 0; } },
  offsetHeight: { get() { return isRow(this) ? heightOf(this) : isList(this) ? listHeight() : 0; } },
  getBoundingClientRect: {
    value() { return isList(this) ? new DOMRect(0, LIST_TOP, 300, listHeight()) : new DOMRect(0, 0, 0, 0); },
  },
});

let lastFrame = 0;
const frames = new Map(); // the animation frames asked for, neither run nor cancelled
globalThis.requestAnimationFrame = (callback) => {
  frames.set(++lastFrame, callback);
  return lastFrame;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);

let current;
let updates;
let replaceItems;
let setListStatus;

beforeEach(() => {
  updates = 0;
});
afterEach(() => {
  cleanup();
  frames.clear();
});

const line = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const SALT = line('salt');
const MILK = line('milk', { checked: true });
const TEA = line('tea');
const RICE = line('rice');
const FOUR = [SALT, MILK, TEA, RICE];
const FOUR_IDS = ['salt', 'milk', 'tea', 'rice'];

/** A stand-in for useShoppingList: every change is applied twice, as after a lost answer. */
function Harness({ items }) {
  const [value, setValue] = useState({ items });
  const [status, setStatus] = useState('ready');
  setListStatus = setStatus;
  current = value;
  replaceItems = (change) => setValue((prev) => ({ items: change(prev.items) }));
  const list = {
    value,
    status,
    saving: false,
    problem: null,
    update: (change) => {
      updates++;
      setValue((prev) => change(change(prev)));
    },
    reload: () => undefined,
  };
  return h(ShoppingListView, { list, recipes: [], recipesReady: true, onAddRecipes: () => undefined, notify: () => undefined });
}

const show = (...items) => render(h(Harness, { items }));
const button = (name) => screen.getByRole('button', { name });
const grip = (name) => button(`Reorder ${name}`);
const shownRows = () => [...document.querySelectorAll('.shopping-name')].map((el) => el.textContent);
const storedIds = () => current.items.map(({ id }) => id);
const said = () => document.querySelector('.shopping > [aria-live="polite"]').textContent;
const shifts = () => rows().map((row) => row.style.transform);
const nextFrame = () => act(() => {
  const waiting = [...frames.values()];
  frames.clear();
  for (const callback of waiting) callback(performance.now());
});

/** A pointer event of one finger or button; y is counted from the top of the list. */
const pointer = (y, more) => ({ pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 5, clientY: LIST_TOP + y, ...more });
/** Takes a row by its grip, at its middle, and drags it to y without letting go. */
function drag(name, y) {
  const held = grip(name);
  fireEvent.pointerDown(held, pointer(middleOf(held.closest('li'))));
  fireEvent.pointerMove(held, pointer(y));
  nextFrame();
  return held;
}
const letGo = (target, y) => fireEvent.pointerUp(target, pointer(y, { buttons: 0 }));
const dragAndDrop = (name, y) => letGo(drag(name, y), y);

/** Just past the middle of the row that is at `to` now, coming from the row at `from`. */
const yFor = (from, to) => middleOf(rows()[to]) + (to > from ? 1 : -1);

function assertNothingHappened(ids) {
  assert.deepEqual(storedIds(), ids);
  assert.equal(updates, 0, 'nothing is saved');
  assert.equal(said(), '');
  assertDragIsOver();
}

function assertDragIsOver() {
  assert.deepEqual(shifts().filter((shift) => shift !== ''), []);
  assert.equal(frames.size, 0, 'an animation frame is left');
}

test('a dropped row takes the position it was dropped at, from every place to every other', () => {
  for (const from of FOUR_IDS.keys()) {
    for (const to of FOUR_IDS.keys()) {
      if (from === to) continue;
      const what = `${FOUR_IDS[from]} to ${to + 1}`;
      updates = 0;
      show(...FOUR);
      dragAndDrop(FOUR_IDS[from], yFor(from, to));

      const expected = FOUR_IDS.toSpliced(from, 1).toSpliced(to, 0, FOUR_IDS[from]);
      assert.deepEqual(shownRows(), expected, what);
      assert.deepEqual(storedIds(), expected, `${what}: the order is stored`);
      assert.equal(updates, 1, what);
      const name = FOUR_IDS[from];
      assert.equal(said(), `${name[0].toUpperCase()}${name.slice(1)} moved to position ${to + 1} of 4`);
      assert.ok(document.activeElement === grip(name), `${what}: the grip has the focus`);
      assertDragIsOver();
      cleanup();
    }
  }
});

test('a row can be let go far outside the list, and then lands at that end', () => {
  show(...FOUR);
  dragAndDrop('milk', 5000);
  assert.deepEqual(storedIds(), ['salt', 'tea', 'rice', 'milk']);
  assert.equal(said(), 'Milk moved to position 4 of 4');
  dragAndDrop('rice', -5000);
  assert.deepEqual(storedIds(), ['rice', 'salt', 'tea', 'milk']);
  assert.equal(said(), 'Rice moved to position 1 of 4');
});

test('during the drag the passed rows make room, but the order waits for the drop', () => {
  show(...FOUR);
  drag('salt', yFor(0, 2));
  // Held at 30 and now at 151; the two rows it passed move up by its height.
  assert.deepEqual(shifts(), ['translateY(121px)', 'translateY(-60px)', 'translateY(-60px)', '']);
  assert.deepEqual(shownRows(), FOUR_IDS);
  assert.equal(updates, 0);
  assert.equal(said(), '');
});

test('a row of several stored lines that are apart is dropped as one', () => {
  const eggs = [line('a', { amount: '2', item: 'eggs' }), SALT, line('b', { amount: '1', item: 'egg' }), TEA];
  show(...eggs);
  assert.deepEqual(shownRows(), ['3 eggs', 'salt', 'tea']);
  dragAndDrop('3 eggs', yFor(0, 1));
  assert.deepEqual(shownRows(), ['salt', '3 eggs', 'tea']);
  assert.equal(said(), '3 eggs moved to position 2 of 3');
  cleanup();

  show(...eggs);
  dragAndDrop('3 eggs', 5000);
  assert.deepEqual(shownRows(), ['salt', 'tea', '3 eggs']);
  assert.deepEqual(storedIds(), ['salt', 'tea', 'a', 'b']);
  assert.ok(document.activeElement === grip('3 eggs'));
  cleanup();

  // Another row is dropped above it, and below it.
  show(...eggs);
  dragAndDrop('tea', yFor(2, 0));
  assert.deepEqual(shownRows(), ['tea', '3 eggs', 'salt']);
  dragAndDrop('tea', yFor(0, 1));
  assert.deepEqual(shownRows(), ['3 eggs', 'tea', 'salt']);
  assert.deepEqual(storedIds().toSorted(), ['a', 'b', 'salt', 'tea'], 'no line is lost or doubled');
});

test('a checked row stays checked when it is dropped, and the others stay as they were', () => {
  show(...FOUR);
  dragAndDrop('milk', yFor(1, 3));
  assert.deepEqual(current.items, [SALT, TEA, RICE, MILK]);
  assert.ok(screen.getByRole('checkbox', { name: 'milk' }).checked);
  dragAndDrop('milk', yFor(3, 0));
  assert.deepEqual(current.items, [MILK, SALT, TEA, RICE]);
  assert.ok(screen.getByRole('checkbox', { name: 'milk' }).checked);
});

test('a row is dropped past one whose form is open, which keeps its place and what was typed', () => {
  show(...FOUR);
  fireEvent.click(button('Edit tea'));
  const typed = screen.getByLabelText('Item');
  fireEvent.change(typed, { target: { value: 'green tea' } });
  assert.ok(rows()[2].dataset.rowKey, 'the open form is a position');
  assert.equal(screen.queryByRole('button', { name: 'Reorder tea' }), null);

  dragAndDrop('milk', yFor(1, 2));
  assert.deepEqual(storedIds(), ['salt', 'tea', 'milk', 'rice']);
  assert.equal(said(), 'Milk moved to position 3 of 4');
  dragAndDrop('rice', yFor(3, 1));
  assert.deepEqual(storedIds(), ['salt', 'rice', 'tea', 'milk']);
  // The form is the last row now, and a row goes to the end past it.
  dragAndDrop('milk', yFor(3, 0));
  dragAndDrop('salt', 5000);
  assert.deepEqual(storedIds(), ['milk', 'rice', 'tea', 'salt']);
  assert.equal(said(), 'Salt moved to position 4 of 4');

  assert.ok(screen.getByLabelText('Item') === typed, 'the same text box');
  assert.equal(typed.value, 'green tea');
  fireEvent.click(button('Save'));
  assert.deepEqual(shownRows(), ['milk', 'rice', 'green tea', 'salt']);
});

test('a row lands above an open form whose item was deleted elsewhere, with and without a row after it', () => {
  for (const [deleted, to, expected] of [
    ['tea', 1, ['milk', 'salt', 'rice']],
    ['rice', 2, ['milk', 'tea', 'salt']],
  ]) {
    show(...FOUR);
    fireEvent.click(button(`Edit ${deleted}`));
    act(() => replaceItems((items) => items.filter(({ id }) => id !== deleted)));
    assert.equal(rows().length, 4, 'the form is still a position');
    dragAndDrop('salt', yFor(0, to));
    assert.deepEqual(storedIds(), expected);
    assert.equal(said(), `Salt moved to position ${to + 1} of 4`);
    cleanup();
  }
});

test('a row dropped where it was changes, saves and says nothing', () => {
  show(...FOUR);
  const held = drag('milk', yFor(1, 3));
  assert.notEqual(shifts()[1], '', 'it was dragged');
  fireEvent.pointerMove(held, pointer(middleOf(rows()[1]) + 8));
  letGo(held, middleOf(rows()[1]) + 8);
  assertNothingHappened(FOUR_IDS);
  cleanup();

  // Nor are the lines of a row that are apart brought together.
  show(line('a', { amount: '2', item: 'eggs' }), SALT, line('b', { amount: '1', item: 'egg' }), TEA);
  dragAndDrop('3 eggs', middleOf(rows()[0]) + 8);
  assertNothingHappened(['a', 'salt', 'b', 'tea']);
});

const ENDINGS = {
  Escape: (held) => fireEvent.keyDown(held, { key: 'Escape' }),
  'a cancelled pointer': (held) => fireEvent.pointerCancel(held, pointer(150, { buttons: 0 })),
};
for (const [name, end] of Object.entries(ENDINGS)) {
  test(`${name} ends the drag with nothing changed, saved or said`, () => {
    show(...FOUR);
    const held = drag('salt', yFor(0, 2));
    assert.notEqual(shifts()[0], '', 'it was dragged');
    end(held);
    assertDragIsOver();
    letGo(held, 151);
    assertNothingHappened(FOUR_IDS);
  });
}

for (const frameFirst of [true, false]) {
  test(`a row deleted on another device during its drag is not dropped, let go ${frameFirst ? 'later' : 'at once'}`, () => {
    show(...FOUR);
    drag('salt', yFor(0, 2));
    act(() => replaceItems((items) => items.filter(({ id }) => id !== 'salt')));
    if (frameFirst) nextFrame();
    // Its grip is gone, so what is under the pointer hears of the release.
    letGo(document.body, 151);
    assertNothingHappened(['milk', 'tea', 'rice']);
    dragAndDrop('rice', yFor(2, 0));
    assert.deepEqual(storedIds(), ['rice', 'milk', 'tea'], 'the next drag works');
  });
}

test('a row is dropped among the rows that are left when another one is deleted during the drag', () => {
  show(...FOUR);
  const held = drag('salt', 5000);
  act(() => replaceItems((items) => items.filter(({ id }) => id !== 'rice')));
  nextFrame();
  letGo(held, 5000);
  assert.deepEqual(storedIds(), ['milk', 'tea', 'salt']);
  assert.equal(said(), 'Salt moved to position 3 of 3');
});

test('a drop on a list that went out of use during the drag changes nothing', () => {
  show(...FOUR);
  const held = drag('salt', 5000);
  act(() => setListStatus('failed'));
  letGo(held, 5000);
  act(() => setListStatus('ready'));
  assertNothingHappened(FOUR_IDS);
});

/** A press as the browser reports it: a click with a detail follows the pointer. */
function tap(name, wobble = 0) {
  const held = grip(name);
  const y = middleOf(held.closest('li'));
  fireEvent.pointerDown(held, pointer(y));
  fireEvent.pointerMove(held, pointer(y + wobble));
  letGo(held, y + wobble);
  fireEvent.click(held, { detail: 1 });
}
const expanded = () =>
  screen.getAllByRole('button', { name: /^Reorder / }).filter((el) => el.getAttribute('aria-expanded') === 'true')
    .map((el) => el.getAttribute('aria-label'));

test('a tap on a grip shows the arrows of that row only, and another tap hides them', () => {
  show(...FOUR);
  assert.equal(grip('salt').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(expanded(), []);
  tap('salt', 3);
  assert.deepEqual(expanded(), ['Reorder salt']);
  tap('tea');
  assert.deepEqual(expanded(), ['Reorder tea']);
  tap('tea');
  assert.deepEqual(expanded(), []);
  // Enter and Space reach a button as a click without a detail.
  fireEvent.click(grip('rice'), { detail: 0 });
  assert.deepEqual(expanded(), ['Reorder rice']);
  assertNothingHappened(FOUR_IDS);
});

test('the click that ends a drag is not a tap', () => {
  show(...FOUR);
  dragAndDrop('salt', yFor(0, 2));
  fireEvent.click(grip('salt'), { detail: 1 });
  assert.deepEqual(expanded(), []);
});

test('the only row cannot be reordered: its grip is disabled', () => {
  show(SALT);
  assert.ok(grip('salt').disabled);
  cleanup();
  show(SALT, TEA);
  assert.ok(!grip('salt').disabled && !grip('tea').disabled);
  // A form is a row to pass, so the row beside it can still be dragged.
  fireEvent.click(button('Edit tea'));
  assert.ok(!grip('salt').disabled);
});

function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}
const listOf = (...ids) => deepFreeze({ items: ids.map((id) => line(id)) });
const idsOf = (list) => list.items.map(({ id }) => id);

test('moveRowToEnd puts the lines last, in their own order, and leaves the others in theirs', () => {
  const start = listOf('r1', 'milk', 'r2', 'salt', 'r3', 'tea');
  const moved = moveRowToEnd(['r3', 'r1', 'r2'])(start);
  assert.deepEqual(idsOf(moved), ['milk', 'salt', 'tea', 'r1', 'r2', 'r3']);
  // Every line is the stored one, not a copy.
  for (const item of moved.items) assert.ok(start.items.includes(item));
  assert.deepEqual(idsOf(moveRowToEnd(['milk'])(start)), ['r1', 'r2', 'salt', 'r3', 'tea', 'milk']);
  assert.deepEqual(idsOf(moveRowToEnd(['ghost', 'milk', 'milk'])(start)), ['r1', 'r2', 'salt', 'r3', 'tea', 'milk']);
});

test('moveRowToEnd done twice is the same as once', () => {
  const change = moveRowToEnd(['r1', 'r2']);
  const once = change(listOf('r1', 'milk', 'r2', 'salt'));
  assert.deepEqual(idsOf(once), ['milk', 'salt', 'r1', 'r2']);
  // The same object: nothing is saved the second time.
  assert.equal(change(once), once);
});

test('moveRowToEnd gives the same list back when there is nothing to move', () => {
  const start = listOf('milk', 'r1', 'r2');
  for (const ids of [['r1', 'r2'], ['r2'], ['ghost'], [], ['__proto__']]) {
    assert.equal(moveRowToEnd(ids)(start), start, JSON.stringify(ids));
  }
  const empty = listOf();
  assert.equal(moveRowToEnd(['milk'])(empty), empty);
});
