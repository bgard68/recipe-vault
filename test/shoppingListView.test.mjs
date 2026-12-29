// The shopping list screen: every action by mouse and by keyboard, its states, where focus goes,
// and what assistive technology is told.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { ShoppingListView } from '../src/components/ShoppingListView.tsx';

const realPrint = window.print;
const realConsoleError = console.error;
const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
let current;
let changes;
let notes;
let reloads;
let replaceItems;

beforeEach(() => {
  changes = [];
  notes = [];
  reloads = 0;
});
afterEach(() => {
  cleanup();
  window.print = realPrint;
  console.error = realConsoleError;
  if (realClipboard) Object.defineProperty(navigator, 'clipboard', realClipboard);
  else delete navigator.clipboard;
});

const line = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const BEEF = line('beef', { amount: '2', unit: 'lb', sources: ['Stew', 'Pie'] });
const SALT = line('salt');
const EGGS = line('eggs', { amount: '6' });
const MILK = line('milk', { checked: true });

/** A stand-in for useShoppingList: every change is applied twice, as after a lost answer. */
function Harness({ items, document: fields }) {
  const [value, setValue] = useState({ items });
  current = value;
  replaceItems = (change) => setValue((prev) => ({ items: change(prev.items) }));
  const list = {
    value,
    status: 'ready',
    saving: false,
    problem: null,
    update: (change) => {
      changes.push(change);
      setValue((prev) => change(change(prev)));
    },
    reload: () => reloads++,
    ...fields,
  };
  return h(ShoppingListView, { list, notify: (message) => notes.push(message) });
}

const show = (items, document) => render(h(Harness, { items, document }));
const button = (name) => screen.getByRole('button', { name });
const box = (name) => screen.getByRole('checkbox', { name });
const names = () => current.items.map((item) => item.item);
const said = () => document.querySelector('[aria-live="polite"]').textContent;
const input = () => screen.getByLabelText('Add an item');
const type = (element, value) => fireEvent.change(element, { target: { value } });

/** Focuses the control and presses it as a keyboard does: a button's Enter arrives as a click. */
function press(element) {
  act(() => element.focus());
  assert.ok(document.activeElement === element, 'the control can take focus');
  fireEvent.click(element);
}

test('checking an item crosses it out in its place, says so, and keeps the focus', () => {
  show([BEEF, SALT, EGGS]);
  press(box('2 lb beef'));
  assert.deepEqual(current.items.map((item) => item.checked), [true, false, false]);
  assert.deepEqual(shownRows(), ['2 lb beef', 'salt', '6 eggs'], 'no row moved');
  assert.ok(box('2 lb beef').checked);
  const crossedOut = [...document.querySelectorAll('.shopping-line.is-checked .shopping-name')].map((el) => el.textContent);
  assert.deepEqual(crossedOut, ['2 lb beef']);
  assert.ok(document.activeElement === box('2 lb beef'), 'the item keeps focus');
  assert.equal(said(), '2 lb beef: checked off');
});

test('checking the last item, and then the only one left, keeps the focus on it', () => {
  show([SALT, EGGS]);
  press(box('6 eggs'));
  assert.ok(document.activeElement === box('6 eggs'), 'the eggs keep focus');
  assert.ok(screen.queryByText('Everything is checked off.') === null, 'salt is still to buy');
  press(box('salt'));
  assert.ok(document.activeElement === box('salt'), 'salt keeps focus');
  assert.ok(screen.getByText('Everything is checked off.'));
});

test('unchecking an item takes the line through it away', () => {
  show([SALT, MILK]);
  fireEvent.click(box('milk'));
  assert.equal(current.items[1].checked, false);
  assert.ok(document.querySelector('.is-checked') === null, 'nothing is crossed out');
  assert.deepEqual(shownRows(), ['salt', 'milk']);
  assert.equal(said(), 'milk: to buy');
});

test('an item is added by typing, with the button or Enter, and the box is ready for the next', () => {
  show([]);
  type(input(), '2 lb potatoes');
  fireEvent.click(button('Add'));
  assert.deepEqual([current.items[0].amount, current.items[0].unit, current.items[0].item], ['2', 'lb', 'potatoes']);
  assert.equal(input().value, '');
  assert.ok(document.activeElement === input(), 'the new item field has focus');
  assert.equal(said(), '2 lb potatoes added');
  type(input(), 'milk');
  fireEvent.submit(input().form); // What the browser does on Enter.
  assert.deepEqual(names(), ['potatoes', 'milk']);
});

test('an empty item, one that is too long and a full list are explained', () => {
  const { unmount } = show([]);
  fireEvent.click(button('Add'));
  assert.equal(screen.getByRole('alert').textContent, 'Enter an item.');
  assert.equal(input().getAttribute('aria-invalid'), 'true');
  assert.equal(input().getAttribute('aria-describedby'), screen.getByRole('alert').id);
  type(input(), 'x'.repeat(301));
  assert.ok(screen.queryByRole('alert') === null, 'no problem is shown');
  fireEvent.click(button('Add'));
  assert.match(screen.getByRole('alert').textContent, /at most 300/);
  unmount();

  show(Array.from({ length: 300 }, (_, i) => line(`id${i}`)));
  type(input(), 'milk');
  fireEvent.click(button('Add'));
  assert.match(screen.getByRole('alert').textContent, /list is full/);
  assert.equal(input().value, 'milk');
  assert.deepEqual(changes, []);
});

test('an item is edited: only the changed field is sent, and focus returns to its Edit button', () => {
  show([BEEF, SALT]);
  press(button('Edit 2 lb beef'));
  assert.ok(document.activeElement === screen.getByLabelText('Item'), 'the item field has focus');
  type(screen.getByLabelText('Amount'), ' 3 ');
  fireEvent.submit(screen.getByRole('form', { name: 'Edit 2 lb beef' }));
  assert.deepEqual(current.items[0], { ...BEEF, amount: '3' });
  assert.ok(document.activeElement === button('Edit 3 lb beef'), 'the changed item has focus');
  // Another device's new unit survives this edit of the amount.
  assert.equal(changes[0]({ items: [{ ...BEEF, unit: 'kg' }] }).items[0].unit, 'kg');
});

test('an edit is cancelled with the button or Escape, and an empty item is refused', () => {
  show([BEEF]);
  for (const cancel of [() => fireEvent.click(button('Cancel')), () => fireEvent.keyDown(screen.getByLabelText('Item'), { key: 'Escape' })]) {
    fireEvent.click(button('Edit 2 lb beef'));
    type(screen.getByLabelText('Item'), 'pork');
    cancel();
    assert.ok(document.activeElement === button('Edit 2 lb beef'), 'the item has focus');
  }
  fireEvent.click(button('Edit 2 lb beef'));
  fireEvent.click(button('Save')); // Nothing changed.
  fireEvent.click(button('Edit 2 lb beef'));
  type(screen.getByLabelText('Item'), '  ');
  fireEvent.click(button('Save'));
  assert.equal(screen.getByRole('alert').textContent, 'Enter an item.');
  assert.deepEqual(changes, []);
});

test('an item is deleted, and focus goes to the next one', () => {
  show([BEEF, SALT]);
  press(button('Delete 2 lb beef'));
  assert.deepEqual(names(), ['salt']);
  assert.ok(document.activeElement === box('salt'), 'salt has focus');
  assert.equal(said(), '2 lb beef deleted');
});

test('the checked items are cleared together', () => {
  show([SALT, MILK, line('tea', { checked: true })]);
  press(button('Clear checked items'));
  assert.deepEqual(names(), ['salt']);
  assert.equal(said(), '2 items cleared');
  assert.ok(document.activeElement === screen.getByRole('heading', { name: 'Shopping list' }), 'the heading has focus');
});

test('clearing everything asks first; Cancel, Escape and the backdrop keep the list', () => {
  show([SALT, MILK]);
  const escapesOnWindow = [];
  const onWindow = (e) => escapesOnWindow.push(e.key);
  window.addEventListener('keydown', onWindow);
  const ways = [
    () => fireEvent.click(button('Cancel')),
    () => fireEvent.keyDown(document.activeElement, { key: 'Escape' }),
    () => fireEvent.click(screen.getByRole('alertdialog')),
  ];
  for (const close of ways) {
    press(button('Clear all'));
    const dialog = screen.getByRole('alertdialog', { name: 'Clear the shopping list?' });
    assert.match(document.getElementById(dialog.getAttribute('aria-describedby')).textContent, /All 2 items, checked or not/);
    assert.ok(document.activeElement === button('Cancel'), 'Cancel has focus');
    close();
    assert.ok(screen.queryByRole('alertdialog') === null, 'the question is closed');
    assert.ok(document.activeElement === button('Clear all'), 'the button that asked has focus');
  }
  window.removeEventListener('keydown', onWindow);
  assert.deepEqual(escapesOnWindow, []);
  assert.deepEqual(changes, []);

  press(button('Clear all'));
  press(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear all' }));
  assert.deepEqual(names(), []);
  assert.ok(screen.getByText('Nothing to buy'));
  assert.ok(document.activeElement === screen.getByRole('heading', { name: 'Shopping list' }), 'the heading has focus');
  // An item another device added meanwhile is not cleared.
  assert.deepEqual(changes[0]({ items: [SALT, line('new')] }).items.map((item) => item.id), ['new']);
});

test('what is left to buy is copied, and a copy that fails is said to have failed', async () => {
  show([BEEF, SALT, MILK]);
  const copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => copied.push(text) } });
  fireEvent.click(button('Copy'));
  await waitFor(() => assert.deepEqual(notes, ['Copied 2 items.']));
  assert.deepEqual(copied, ['- 2 lb beef\n- salt']);

  console.error = () => undefined; // reportError logs the failure this test causes on purpose.
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  fireEvent.click(button('Copy'));
  await waitFor(() => assert.equal(notes[1], 'The list could not be copied.'));
});

test('the list is printed, and with nothing left there is nothing to copy or print', () => {
  let prints = 0;
  window.print = () => prints++;
  show([SALT]);
  fireEvent.click(button('Print'));
  assert.equal(prints, 1);
  fireEvent.click(box('salt'));
  assert.deepEqual([button('Copy').disabled, button('Print').disabled], [true, true]);
});

test('each line says which recipes it is for, as the description of its checkbox', () => {
  show([BEEF, SALT]);
  assert.equal(document.getElementById(box('2 lb beef').getAttribute('aria-describedby')).textContent, 'For Stew, Pie');
  assert.equal(box('salt').getAttribute('aria-describedby'), null);
});

test('user text is only ever text', () => {
  const html = '<img src=x onerror=alert(1)>';
  show([line('a', { amount: html, unit: html, item: html, sources: [html] })]);
  assert.ok(document.querySelector('img') === null, 'the texts are text, not markup');
  assert.equal(screen.getByText(`For ${html}`).textContent, `For ${html}`);
});

test('the empty and the loading list', () => {
  const { unmount } = show([]);
  assert.ok(screen.getByText('Nothing to buy'));
  assert.ok(screen.queryByRole('button', { name: 'Clear all' }) === null, 'there is nothing to clear');
  unmount();
  show([], { status: 'loading' });
  assert.match(screen.getByRole('status').textContent, /Loading/);
  assert.ok(screen.queryByText('Nothing to buy') === null, 'the list is not called empty');
  assert.ok(screen.queryByLabelText('Add an item') === null, 'nothing can be added yet');
});

test('a list that failed to load says so and can be tried again', () => {
  const { unmount } = show([], { status: 'failed', problem: 'No connection.' });
  assert.match(screen.getByRole('alert').textContent, /No connection\./);
  assert.ok(screen.queryByText('Nothing to buy') === null, 'the list is not called empty');
  press(button('Try again'));
  assert.equal(reloads, 1);
  unmount();
  // Without a reason, and with a list from before: still readable, but not changeable.
  show([SALT], { status: 'failed' });
  assert.match(screen.getByRole('alert').textContent, /could not be loaded/);
  assert.ok(box('salt').matches(':disabled') || box('salt').closest('fieldset').disabled);
});

test('saving and a problem with it are shown, and the list stays usable', () => {
  for (const items of [[SALT], []]) {
    const { unmount } = show(items, { saving: true });
    assert.ok(screen.getByText(/Saving/));
    assert.ok(screen.queryByRole('alert') === null, 'no problem is shown');
    unmount();
  }
  show([SALT], { saving: true, problem: 'Your last change was not saved.' });
  assert.ok(screen.queryByText(/Saving/) === null, 'it may not be tried again');
  assert.match(screen.getByRole('alert').textContent, /not saved/);
  fireEvent.click(button('Reload the list'));
  assert.equal(reloads, 1);
  fireEvent.click(box('salt'));
  assert.equal(current.items[0].checked, true);
});

test('every control has a name and is a native one the keyboard reaches', () => {
  show([BEEF, MILK]);
  fireEvent.click(button('Edit 2 lb beef'));
  const controls = [...document.querySelectorAll('button, input')];
  assert.ok(controls.length >= 12);
  for (const control of controls) {
    assert.notEqual(control.tabIndex, -1);
    const name = control.getAttribute('aria-label') ?? control.getAttribute('aria-labelledby') ?? (control.labels?.[0]?.textContent || control.textContent);
    assert.ok(name.trim(), control.outerHTML);
  }
  assert.deepEqual([...document.querySelectorAll('[onclick], [role="button"]')], []);
});

test('lines for the same thing are one row, and every action reaches all of them', () => {
  const eggs = [line('a', { amount: '2', item: 'eggs', sources: ['Cake'] }), line('b', { amount: '1', item: 'egg', sources: ['Pie'] })];
  show([...eggs, SALT]);
  assert.equal(screen.getAllByRole('checkbox').length, 2);
  assert.ok(screen.getByText('For Cake, Pie'));
  fireEvent.click(box('3 eggs'));
  // Still one row, where it was: one line now, with the total and both recipes.
  assert.deepEqual(current.items, [{ ...eggs[0], amount: '3', checked: true, sources: ['Cake', 'Pie'] }, SALT]);
  assert.deepEqual(shownRows(), ['3 eggs', 'salt']);
  fireEvent.click(box('3 eggs'));
  assert.deepEqual(current.items.map((item) => item.checked), [false, false]);
  cleanup();
  show([...eggs, SALT]);
  fireEvent.click(button('Edit 3 eggs'));
  type(screen.getByLabelText('Amount'), '12');
  fireEvent.click(button('Save'));
  assert.deepEqual(current.items.map(({ id, amount }) => [id, amount]), [['a', '12'], ['salt', '']]);
  cleanup();
  show([...eggs, SALT]);
  fireEvent.click(button('Delete 3 eggs'));
  assert.deepEqual(names(), ['salt']);
});

test('a total in two parts is shown, edited and saved as one amount', () => {
  const milk = [line('a', { amount: '1', unit: 'cup', item: 'milk' }), line('b', { amount: '1', unit: 'tsp', item: 'milk' })];
  show(milk);
  assert.ok(box('1 cup + 1 tsp milk'));
  fireEvent.click(button('Edit 1 cup + 1 tsp milk'));
  assert.deepEqual(['Amount', 'Unit', 'Item'].map((name) => screen.getByLabelText(name).value), ['1 cup + 1 tsp', '', 'milk']);
  fireEvent.click(button('Save')); // Nothing changed.
  assert.deepEqual(changes, []);
  fireEvent.click(button('Edit 1 cup + 1 tsp milk'));
  type(screen.getByLabelText('Amount'), '2 cups');
  fireEvent.click(button('Save'));
  assert.ok(box('2 cups milk'));
  assert.deepEqual(current.items, [{ ...milk[0], amount: '2 cups', unit: '' }]);
});

test('items with the same id are all shown', () => {
  show([line('x', { item: 'tea' }), line('x', { item: 'jam' })]);
  assert.ok(box('tea') && box('jam'));
});

/** What another device saved, as it arrives: no control was pressed for it. */
const elsewhere = (change) => act(() => replaceItems(change));
const shownRows = () => screen.getAllByRole('checkbox').map((el) => document.getElementById(el.getAttribute('aria-labelledby')).textContent);
const save = () => fireEvent.click(button('Save'));

test('an open form edits what it was opened on, not a line that joined the row since', () => {
  const eggs = line('a', { amount: '3', item: 'eggs', sources: ['Cake'] });
  // On this device: an item is typed while the form is open.
  const { unmount } = show([eggs]);
  fireEvent.click(button('Edit 3 eggs'));
  type(input(), '2 eggs');
  fireEvent.click(button('Add'));
  assert.equal(screen.getByLabelText('Amount').value, '3');
  type(screen.getByLabelText('Amount'), '4');
  save();
  assert.deepEqual(current.items.map(({ amount, sources }) => [amount, sources]), [['4', ['Cake']], ['2', []]]);
  assert.deepEqual(shownRows(), ['6 eggs']);
  assert.equal(said(), '6 eggs saved', 'the row that is there now');
  unmount();

  // On another device: a recipe is added, to a row that had two lines already.
  show([eggs, line('b', { amount: '1', item: 'egg', sources: ['Pie'] })]);
  fireEvent.click(button('Edit 4 eggs'));
  elsewhere((items) => [...items, line('c', { amount: '2', item: 'eggs', sources: ['Omelette'] })]);
  type(screen.getByLabelText('Amount'), '5');
  save();
  assert.deepEqual(current.items.map(({ id, amount, sources }) => [id, amount, sources]), [['a', '5', ['Cake', 'Pie']], ['c', '2', ['Omelette']]]);
});

test('a row renamed into another one leaves focus on the next row and tells the new total', () => {
  show([line('y', { amount: '1', item: 'onions' }), line('z', { amount: '1', item: 'shallots' }), SALT]);
  press(button('Edit 1 shallots'));
  type(screen.getByLabelText('Item'), 'onions');
  save();
  assert.deepEqual(shownRows(), ['2 onions', 'salt']);
  assert.ok(document.activeElement === box('salt'), 'focus is on the next row');
  assert.equal(said(), '2 onions saved');
});

test('an edit is announced with its new text', () => {
  show([BEEF, SALT]);
  fireEvent.click(button('Edit 2 lb beef'));
  type(screen.getByLabelText('Item'), 'pork');
  save();
  assert.equal(said(), '2 lb pork saved');
});

test('spaces typed around a field are no change', () => {
  show([line('a', { amount: '2', item: 'eggs' }), line('b', { amount: '1', item: 'egg' })]);
  fireEvent.click(button('Edit 3 eggs'));
  type(screen.getByLabelText('Amount'), '3 ');
  type(screen.getByLabelText('Item'), ' eggs');
  save();
  assert.deepEqual(changes, []);
  assert.equal(current.items.length, 2);
});

test('the field that is wrong is marked and focused, and only that one', () => {
  show([BEEF]);
  fireEvent.click(button('Edit 2 lb beef'));
  for (const [name, bad, good, message] of [['Amount', '1'.repeat(301), '2', /at most 300/], ['Unit', 'u'.repeat(301), 'lb', /at most 300/], ['Item', ' ', 'beef', /Enter an item/]]) {
    type(screen.getByLabelText(name), bad);
    save();
    assert.match(screen.getByRole('alert').textContent, message);
    assert.ok(document.activeElement === screen.getByLabelText(name), `${name} has focus`);
    for (const field of ['Amount', 'Unit', 'Item']) {
      const element = screen.getByLabelText(field);
      assert.equal(element.getAttribute('aria-invalid') === 'true', field === name, `${field} beside a wrong ${name}`);
      assert.equal(element.getAttribute('aria-describedby'), field === name ? screen.getByRole('alert').id : null);
    }
    type(screen.getByLabelText(name), good);
  }
  assert.deepEqual(changes, []);
});

test('Escape in the edit form is not heard by what is underneath', () => {
  show([BEEF]);
  const heard = [];
  const listener = (e) => heard.push(e.key);
  document.addEventListener('keydown', listener);
  window.addEventListener('keydown', listener);
  try {
    fireEvent.click(button('Edit 2 lb beef'));
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'a' });
    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' });
  } finally {
    document.removeEventListener('keydown', listener);
    window.removeEventListener('keydown', listener);
  }
  assert.deepEqual(heard, ['a', 'a'], 'other keys go on');
  assert.ok(button('Edit 2 lb beef'), 'the form closed');
});

test('"Clear checked items" keeps what was unchecked elsewhere meanwhile', () => {
  show([SALT, MILK]);
  fireEvent.click(button('Clear checked items'));
  const theirs = { items: [SALT, { ...MILK, checked: false }] };
  assert.deepEqual(changes[0](theirs), theirs);
});

test('a list is full by its stored lines, also when they are few rows, and says how to make room', () => {
  show(Array.from({ length: 300 }, (_, i) => line(`e${i}`, { amount: '1', item: 'egg' })));
  assert.equal(shownRows().length, 1);
  type(input(), 'milk');
  fireEvent.click(button('Add'));
  assert.equal(screen.getByRole('alert').textContent, 'The list is full. Clear the checked items or delete some first.');
  assert.deepEqual(changes, []);
});

test('focus stays where the user put it', () => {
  show([BEEF, SALT]);
  act(() => input().focus());
  fireEvent.click(box('2 lb beef'));
  assert.ok(document.activeElement === input(), 'the box to type in keeps focus');
});

test('a row of several lines keeps its place and the focus when it is checked and unchecked', () => {
  show([line('a', { amount: '2', item: 'eggs' }), line('b', { amount: '1', item: 'egg' }), SALT]);
  press(box('3 eggs'));
  assert.deepEqual(shownRows(), ['3 eggs', 'salt'], 'it does not fall apart');
  assert.ok(box('3 eggs').checked && document.activeElement === box('3 eggs'), 'checked, with focus');
  press(box('3 eggs'));
  assert.deepEqual(shownRows(), ['3 eggs', 'salt']);
  assert.ok(!box('3 eggs').checked && document.activeElement === box('3 eggs'), 'unchecked, with focus');
});

test('focus does not jump later because of an edit that left the list as it was', () => {
  show([BEEF, SALT], { update: () => undefined });
  press(button('Edit 2 lb beef'));
  type(screen.getByLabelText('Amount'), '3');
  save();
  assert.ok(document.activeElement === button('Edit 2 lb beef'), 'focus is on the Edit button');
  act(() => document.activeElement.blur());
  elsewhere((items) => [...items, line('tea')]);
  assert.ok(document.activeElement === document.body, 'nothing was pressed');
});

test('a row from a recipe reads as a cook measures it everywhere, and its form has the stored amount', () => {
  show([line('a', { amount: '3.04', item: 'large eggs', sources: ['Cake'] }), SALT]);
  const row = box('3 large eggs').closest('li');
  assert.match(row.textContent, /^3 large eggs/);
  assert.ok(button('Delete 3 large eggs'));
  press(button('Edit 3 large eggs'));
  assert.ok(screen.getByRole('form', { name: 'Edit 3 large eggs' }));
  assert.equal(screen.getByLabelText('Amount').value, '3.04');
  fireEvent.click(button('Save'));
  assert.equal(current.items[0].amount, '3.04', 'nothing was changed');
  press(box('3 large eggs'));
  assert.equal(said(), '3 large eggs: checked off');
});

test('a refused item is no longer spoken of once the list has changed', () => {
  show([SALT]);
  press(button('Add'));
  assert.ok(screen.getByText('Enter an item.'));
  press(box('salt'));
  assert.ok(screen.getByText('Enter an item.'), 'checking one off does not change that');
  act(() => replaceItems(() => []));
  assert.ok(!screen.queryByText('Enter an item.'));
});

test('the heading counts rows, to buy and checked off', () => {
  show([line('a', { amount: '2', item: 'eggs' }), line('b', { amount: '1', item: 'egg' }), SALT, MILK]);
  assert.match(document.querySelector('.hero-subtitle').textContent, /^2 to buy, 1 checked off$/);
});

test('only what is left to buy is printed', () => {
  show([BEEF, MILK], { saving: true });
  const onPaper = (text) => screen.getByText(text).closest('.no-print') === null;
  assert.ok(onPaper('beef') && onPaper('For Stew, Pie') && onPaper('Shopping list'));
  for (const text of ['milk', /Saving/, 'Print', 'Clear checked items', 'Clear all', 'Add an item']) assert.ok(!onPaper(text), String(text));
  cleanup();
  show([], { saving: true });
  assert.ok(!onPaper(/Saving/));

  const css = readFileSync(new URL('../src/shoppingList.css', import.meta.url), 'utf8');
  const print = css.slice(css.indexOf('@media print'));
  // Without it, the browser draws a checkbox on paper as a solid dark square.
  assert.match(print, /\[data-theme='dark'\] \.shopping \{\s*color-scheme: light;/);
});

test('a problem is shown without "Saving", also on an empty list', () => {
  show([], { saving: true, problem: 'Your last change was not saved.' });
  assert.match(screen.getByRole('alert').textContent, /not saved/);
  assert.ok(screen.queryByText(/Saving/) === null, 'it is not being saved');
});

const clearText = () => document.getElementById(screen.getByRole('alertdialog').getAttribute('aria-describedby')).textContent;

test('the clear dialog counts rows, knows one item, and a click inside it does nothing', () => {
  const { unmount } = show([line('a', { amount: '2', item: 'eggs' }), line('b', { amount: '1', item: 'egg' }), SALT]);
  fireEvent.click(button('Clear all'));
  assert.match(clearText(), /^All 2 items, checked or not, will be removed\./);
  fireEvent.click(screen.getByText(/All 2 items/));
  assert.ok(screen.getByRole('alertdialog'), 'still open');
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear all' }));
  assert.equal(said(), 'Shopping list cleared');
  unmount();

  show([SALT]);
  fireEvent.click(button('Clear all'));
  assert.match(clearText(), /^The item on the list will be removed\./);
});

test('the clear dialog closes when the list is emptied elsewhere, and does not come back', () => {
  show([SALT, MILK]);
  press(button('Clear all'));
  elsewhere(() => []);
  assert.ok(screen.queryByRole('alertdialog') === null, 'there is nothing left to clear');
  assert.ok(document.activeElement === screen.getByRole('heading', { name: 'Shopping list' }), 'focus is on the heading');
  elsewhere(() => [SALT]);
  assert.ok(screen.queryByRole('alertdialog') === null, 'it was not asked for again');
  assert.deepEqual(changes, []);
});

const amountField = () => screen.getByLabelText('Amount');
const news = () => document.querySelector('.shopping-edit [role="status"]').textContent;
const setAll = (checked, ...ids) => elsewhere((items) => items.map((item) => (ids.includes(item.id) ? { ...item, checked } : item)));

/** Opens the form, types an amount and leaves focus in it, as somebody who is still typing. */
function startTyping(name, amount) {
  press(button(`Edit ${name}`));
  act(() => amountField().focus());
  type(amountField(), amount);
}

test('an item checked off elsewhere keeps the edit being typed, and saving it keeps the check', () => {
  show([BEEF, SALT]);
  startTyping('2 lb beef', '3');
  const field = amountField();
  setAll(true, 'beef');
  assert.ok(amountField() === field && document.activeElement === field, 'the same field, still with the focus');
  assert.equal(field.value, '3');
  assert.equal(news(), 'This item was checked off elsewhere.');
  assert.match(document.querySelector('.hero-subtitle').textContent, /^1 to buy, 1 checked off$/);
  assert.deepEqual(shownRows(), ['salt'], 'not a second time beside its form');
  save();
  assert.deepEqual(current.items[0], { ...BEEF, amount: '3', checked: true });
  assert.deepEqual(shownRows(), ['3 lb beef', 'salt'], 'in its place');
  assert.equal(said(), '3 lb beef saved');
  assert.ok(document.activeElement === button('Edit 3 lb beef'), 'the line is still there, so focus is on it');
});

test('an item unchecked elsewhere keeps the edit too', () => {
  show([SALT, MILK]);
  startTyping('milk', '1');
  setAll(false, 'milk');
  assert.equal(news(), 'This item was unchecked elsewhere.');
  assert.deepEqual([amountField().value, document.activeElement === amountField()], ['1', true]);
  save();
  assert.deepEqual(current.items[1], { ...MILK, amount: '1', checked: false });
});

test('cancelling after that leaves the item as it is elsewhere, and focus on its line', () => {
  show([BEEF, SALT]);
  startTyping('2 lb beef', '3');
  setAll(true, 'beef');
  fireEvent.click(button('Cancel'));
  assert.deepEqual(changes, []);
  assert.deepEqual(shownRows(), ['2 lb beef', 'salt']);
  assert.ok(box('2 lb beef').checked);
  assert.ok(document.activeElement === button('Edit 2 lb beef'), 'focus is on its line');
});

test('a row of several lines: a new total is done only when all of it was checked off', () => {
  const eggs = [line('a', { amount: '2', item: 'eggs' }), line('b', { amount: '1', item: 'egg' })];
  for (const [ids, checked] of [[['a', 'b'], true], [['a'], false], [['b'], false]]) {
    show(eggs);
    startTyping('3 eggs', '5');
    setAll(true, ...ids);
    assert.equal(amountField().value, '5');
    save();
    assert.deepEqual(current.items, [{ ...eggs[0], amount: '5', checked }], ids.join());
    cleanup();
  }
});

test('an edit is kept when its line would join one before it, or its first line is deleted', () => {
  const [done, eggs] = [line('a', { amount: '2', item: 'eggs', checked: true }), line('b', { amount: '1', item: 'eggs' })];
  show([done, eggs]);
  startTyping('1 eggs', '6');
  setAll(false, 'a');
  assert.deepEqual([amountField().value, news()], ['6', '']);
  assert.deepEqual(shownRows(), ['2 eggs'], 'the other line is still there to check off');
  save();
  assert.deepEqual(current.items.map(({ amount }) => amount), ['2', '6']);
  cleanup();

  show([{ ...done, checked: false }, eggs, SALT]);
  startTyping('3 eggs', '6');
  elsewhere((items) => items.slice(1));
  assert.equal(amountField().value, '6');
  save();
  assert.deepEqual(current.items, [{ ...eggs, amount: '6' }, SALT]);
});

test('an item deleted elsewhere keeps the edit, and Save adds it again', () => {
  show([BEEF]);
  startTyping('2 lb beef', '3');
  elsewhere(() => []);
  assert.deepEqual([amountField().value, document.activeElement === amountField()], ['3', true]);
  assert.equal(news(), 'This item was deleted. Save adds it again.');
  assert.ok(screen.queryByText('Nothing to buy') === null, 'not while it is being edited');
  save();
  const [{ id, ...added }, ...others] = current.items;
  assert.deepEqual([{ id: 'beef', ...added }, others], [{ ...BEEF, amount: '3' }, []]);
  assert.notEqual(id, 'beef');
  assert.equal(said(), '3 lb beef added');

  // Also with nothing changed: that is what the form says Save does.
  press(button('Edit 3 lb beef'));
  elsewhere(() => []);
  save();
  assert.deepEqual(names(), ['beef']);
});

test('two forms are open at a time, each in its place', () => {
  show([BEEF, SALT, EGGS]);
  press(button('Edit salt'));
  press(button('Edit 2 lb beef'));
  setAll(true, 'beef', 'salt');
  elsewhere((items) => [...items].reverse());
  const forms = screen.getAllByRole('form').map((form) => form.getAttribute('aria-label'));
  assert.deepEqual(forms, ['Edit salt', 'Edit 2 lb beef'], 'in the order of the list');
  assert.deepEqual(shownRows(), ['6 eggs']);
});

test('clearing the items closes the forms that are open on them', () => {
  show([SALT, MILK]);
  press(button('Edit milk'));
  fireEvent.click(button('Clear checked items'));
  assert.deepEqual([names(), screen.queryAllByRole('form').length], [['salt'], 0]);
  press(button('Edit salt'));
  fireEvent.click(button('Clear all'));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear all' }));
  assert.ok(screen.getByText('Nothing to buy'));
});

// What the button opens is in shoppingRecipePicker.test.mjs.
test('"Add from recipes" is under the box to add an item, on a loaded list only, and is not printed', () => {
  const fromRecipes = () => screen.queryByRole('button', { name: 'Add from recipes' });
  show([BEEF]);
  const add = document.querySelector('form.shopping-add');
  assert.ok(add.nextElementSibling.contains(fromRecipes()), 'directly under the box');
  assert.ok(fromRecipes().closest('.no-print') !== null, 'not on the printed page');
  assert.equal(fromRecipes().type, 'button');
  cleanup();

  // An empty list names the button by the words on it.
  show([]);
  const sentence = screen.getByText('Nothing to buy').nextElementSibling;
  assert.equal(sentence.textContent, `Type an item above, or choose ${fromRecipes().textContent.trim()}.`);
  cleanup();

  for (const status of ['loading', 'failed']) {
    // A list that is on screen from before is kept, but nothing can be added to it.
    show([BEEF], { status });
    assert.ok(box('2 lb beef'), status);
    assert.equal(fromRecipes(), null, status);
    cleanup();
  }
});
