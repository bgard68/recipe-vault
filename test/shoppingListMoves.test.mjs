// Moving the shopping list's lines up and down, and the menu that has Edit and Delete on a phone.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { ShoppingListView } from '../src/components/ShoppingListView.tsx';

let current;
let updates;
let replaceItems;

beforeEach(() => {
  updates = 0;
});
afterEach(cleanup);

const line = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const SALT = line('salt');
const MILK = line('milk', { checked: true });
const TEA = line('tea');

/** A stand-in for useShoppingList: every change is applied twice, as after a lost answer. */
function Harness({ items }) {
  const [value, setValue] = useState({ items });
  current = value;
  replaceItems = (change) => setValue((prev) => ({ items: change(prev.items) }));
  const list = {
    value,
    status: 'ready',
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
const box = (name) => screen.getByRole('checkbox', { name });
const shownRows = () => [...document.querySelectorAll('.shopping-name')].map((el) => el.textContent);
const said = () => document.querySelector('[aria-live="polite"]').textContent;
const hasFocus = (element) => document.activeElement === element;

function press(element) {
  act(() => element.focus());
  assert.ok(hasFocus(element), 'the control can take focus');
  fireEvent.click(element);
}

test('an item moves up and down, says where it is, and the arrow keeps the focus', () => {
  show(SALT, MILK, TEA, line('rice'));
  press(button('Move tea up'));
  assert.deepEqual(shownRows(), ['salt', 'tea', 'milk', 'rice']);
  assert.deepEqual(current.items.map(({ id }) => id), ['salt', 'tea', 'milk', 'rice'], 'the order is stored');
  assert.equal(said(), 'Tea moved to position 2 of 4');
  assert.ok(hasFocus(button('Move tea up')), 'the same arrow, to go on with');

  press(button('Move salt down'));
  assert.deepEqual(shownRows(), ['tea', 'salt', 'milk', 'rice']);
  assert.equal(said(), 'Salt moved to position 2 of 4');
  assert.ok(hasFocus(button('Move salt down')));
});

test('at an end of the list the arrow that leads nowhere is off, and the other one takes the focus', () => {
  show(SALT, TEA, line('rice'));
  const off = () => screen.getAllByRole('button', { name: /^Move / }).filter((b) => b.disabled).map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(off(), ['Move salt up', 'Move rice down']);
  press(button('Move tea up'));
  assert.deepEqual(off(), ['Move tea up', 'Move rice down']);
  assert.ok(hasFocus(button('Move tea down')));
  press(button('Move salt down'));
  assert.deepEqual(off(), ['Move tea up', 'Move salt down']);
  assert.ok(hasFocus(button('Move salt up')));
  cleanup();
  show(SALT);
  assert.deepEqual(off(), ['Move salt up', 'Move salt down'], 'the only item cannot move');
});

test('a checked item moves like any other and stays checked', () => {
  show(SALT, MILK, TEA);
  press(button('Move milk up'));
  assert.deepEqual(shownRows(), ['milk', 'salt', 'tea']);
  assert.deepEqual(current.items.map(({ checked }) => checked), [true, false, false]);
  assert.ok(box('milk').checked);
});

test('a row that stands for several stored lines moves as one', () => {
  show(line('a', { amount: '2', item: 'eggs' }), SALT, line('b', { amount: '1', item: 'egg' }), TEA);
  assert.deepEqual(shownRows(), ['3 eggs', 'salt', 'tea']);
  press(button('Move 3 eggs down'));
  assert.deepEqual(shownRows(), ['salt', '3 eggs', 'tea']);
  assert.equal(said(), '3 eggs moved to position 2 of 3');
  assert.ok(hasFocus(button('Move 3 eggs down')));
  press(button('Move tea up'));
  assert.deepEqual(shownRows(), ['salt', 'tea', '3 eggs']);
});

test('an open form keeps its text when its line and the lines beside it move', () => {
  show(SALT, TEA, line('rice'));
  press(button('Edit tea'));
  fireEvent.change(screen.getByLabelText('Item'), { target: { value: 'green tea' } });
  press(button('Move rice up'));
  assert.deepEqual(current.items.map(({ id }) => id), ['salt', 'rice', 'tea']);
  assert.equal(screen.getByLabelText('Item').value, 'green tea');
  fireEvent.click(button('Save'));
  assert.deepEqual(shownRows(), ['salt', 'rice', 'green tea']);
});

test('beside a form whose item was deleted elsewhere nothing moves, and nothing is said or saved', () => {
  show(SALT, TEA);
  press(button('Edit tea'));
  act(() => replaceItems((items) => items.filter(({ id }) => id !== 'tea')));
  press(button('Move salt down'));
  assert.equal(updates, 0);
  assert.equal(said(), '');
  assert.deepEqual(shownRows(), ['salt']);
});

test('a held Enter key moves an item once', () => {
  show(SALT, TEA, line('rice'));
  const arrow = button('Move rice up');
  const held = createEvent.keyDown(arrow, { key: 'Enter', repeat: true });
  fireEvent(arrow, held);
  assert.ok(held.defaultPrevented, 'the browser does not press the button again');
  const first = createEvent.keyDown(arrow, { key: 'Enter' });
  fireEvent(arrow, first);
  assert.ok(!first.defaultPrevented, 'a single press works');
});

test('unchecking an item that adds up with one above it leaves the focus on the list', () => {
  show(line('a', { amount: '2', item: 'eggs' }), line('b', { amount: '1', item: 'eggs', checked: true }), SALT);
  press(box('1 eggs'));
  assert.deepEqual(shownRows(), ['3 eggs', 'salt']);
  assert.ok(hasFocus(box('salt')), 'the row that took its place');
});

test("a line's menu is called after its item, and edits and deletes it", () => {
  show(SALT, TEA);
  press(button('More actions for tea'));
  assert.ok(screen.getByRole('menu', { name: 'More actions for tea' }));
  assert.deepEqual(screen.getAllByRole('menuitem').map((item) => item.textContent), ['Edit', 'Delete']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
  assert.ok(screen.getByRole('form', { name: 'Edit tea' }));
  fireEvent.click(button('Cancel'));
  press(button('More actions for tea'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
  assert.deepEqual(shownRows(), ['salt']);
  assert.equal(said(), 'tea deleted');
  assert.ok(hasFocus(box('salt')));
});

test('where the Edit button is hidden, as on a phone, the menu button has the focus after an edit', () => {
  show(SALT, TEA);
  const focus = HTMLElement.prototype.focus;
  // jsdom has no layout: this is what a browser does with a button that display: none hides.
  HTMLElement.prototype.focus = function (...args) {
    if (!this.classList.contains('wide-only')) focus.apply(this, args);
  };
  try {
    press(button('More actions for tea'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    fireEvent.click(button('Cancel'));
    assert.ok(hasFocus(button('More actions for tea')));
  } finally {
    HTMLElement.prototype.focus = focus;
  }
});

test('"Clear checked items" is there only when an item is checked', () => {
  show(SALT);
  assert.ok(screen.queryByRole('button', { name: 'Clear checked items' }) === null);
  fireEvent.click(box('salt'));
  assert.ok(button('Clear checked items'));
});
