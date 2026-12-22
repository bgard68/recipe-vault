// Moving ingredients up and down in the recipe form: the row moves with its values, id and focus,
// the new position is announced, and the order on screen is what is saved.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { moveRow } from '../src/utils/formRows.ts';

const realConfirm = window.confirm;
let confirmQuestions;
beforeEach(() => {
  confirmQuestions = [];
  window.confirm = (message) => {
    confirmQuestions.push(message);
    return false;
  };
});
afterEach(() => {
  cleanup();
  window.confirm = realConfirm;
});

const FLOUR = { id: 'dup', amount: '1', unit: 'cup', item: 'flour' };
const SUGAR = { id: 'dup', amount: '2', unit: 'tbsp', item: 'sugar' };
const OIL = { id: 'ing-3', amount: '3', unit: 'tsp', item: 'olive oil' };
const BLANK = { id: 'blank', amount: '', unit: '', item: '' };

const recipeWith = (ingredients) => ({
  id: 'recipe-1',
  userId: 'user-1',
  title: 'Pancakes',
  description: '',
  category: 'Breakfast',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients,
  steps: ['Mix'],
  notes: '',
  imageUrl: '',
  sourceUrl: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

function renderForm(initial, parsePasted) {
  const saved = [];
  const closed = [];
  render(
    h(RecipeFormModal, {
      initial,
      saving: false,
      onCancel: () => closed.push('cancel'),
      onSubmit: async (input) => {
        saved.push(input);
      },
      ...(parsePasted && { parsePasted }),
    })
  );
  return { saved, closed };
}

const editForm = (...ingredients) => renderForm(recipeWith(ingredients));
const inputs = (name) => [...document.querySelectorAll(`input[name="${name}"]`)];
const items = () => inputs('ingredientItem').map((input) => input.value);
const button = (name) => screen.getByRole('button', { name });
const press = (name) => {
  button(name).focus(); // A real click does this; fireEvent.click alone does not.
  fireEvent.click(button(name));
};
const announced = () => document.querySelector('.form-section [aria-live="polite"]').textContent;
// Booleans and names only: a failing assert.equal on DOM nodes makes node:assert walk the whole DOM.
const focusedName = () => document.activeElement?.getAttribute('aria-label');
const savedOnce = async (saved, buttonName) => {
  fireEvent.click(button(buttonName));
  await waitFor(() => assert.equal(saved.length, 1));
  return saved[0].ingredients;
};

test('moveRow moves one row a place, and changes nothing at the ends or for an unknown row', () => {
  const rows = ['a', 'b', 'c'].map((rowKey) => ({ rowKey }));
  const keys = (moved) => moved.map((row) => row.rowKey).join('');
  assert.equal(keys(moveRow(rows, 'b', -1)), 'bac');
  assert.equal(keys(moveRow(rows, 'b', 1)), 'acb');
  assert.equal(keys(rows), 'abc', 'the given list is not changed');
  assert.ok(moveRow(rows, 'a', -1) === rows);
  assert.ok(moveRow(rows, 'c', 1) === rows);
  assert.ok(moveRow(rows, 'gone', 1) === rows);
});

test('a row moves with its typed values and its own inputs, even when stored ids repeat', () => {
  editForm(FLOUR, SUGAR, OIL);
  const sugarInput = inputs('ingredientItem')[1];
  fireEvent.change(sugarInput, { target: { value: 'brown sugar' } });
  press('Move brown sugar up');
  assert.deepEqual(items(), ['brown sugar', 'flour', 'olive oil']);
  assert.deepEqual(inputs('ingredientAmount').map((i) => i.value), ['2', '1', '3']);
  assert.deepEqual(inputs('ingredientUnit').map((i) => i.value), ['tbsp', 'cup', 'tsp']);
  assert.ok(inputs('ingredientItem')[0] === sugarInput, 'the row kept its own text box');
  press('Move brown sugar down');
  assert.deepEqual(items(), ['flour', 'brown sugar', 'olive oil']);
});

test('only the first row cannot go up and only the last cannot go down', () => {
  editForm(FLOUR, SUGAR, OIL);
  const disabled = (direction) =>
    ['flour', 'sugar', 'olive oil'].map((name) => button(`Move ${name} ${direction}`).disabled);
  assert.deepEqual(disabled('up'), [true, false, false]);
  assert.deepEqual(disabled('down'), [false, false, true]);
});

test('a single row cannot be moved', () => {
  renderForm(null);
  assert.ok(button('Move ingredient 1 up').disabled);
  assert.ok(button('Move ingredient 1 down').disabled);
});

test('focus stays on the pressed button, then goes to the other one at the end of the list', () => {
  editForm(FLOUR, SUGAR, OIL);
  press('Move olive oil up');
  assert.equal(focusedName(), 'Move olive oil up');
  fireEvent.click(document.activeElement);
  assert.deepEqual(items(), ['olive oil', 'flour', 'sugar']);
  assert.equal(focusedName(), 'Move olive oil down');
  fireEvent.click(document.activeElement);
  assert.equal(focusedName(), 'Move olive oil down');
  fireEvent.click(document.activeElement);
  assert.deepEqual(items(), ['flour', 'sugar', 'olive oil']);
  assert.equal(focusedName(), 'Move olive oil up');
});

test('a held Enter key does not keep pressing a move button', () => {
  editForm(FLOUR, SUGAR);
  const up = button('Move sugar up');
  const keyDown = (repeat) => {
    const event = createEvent.keyDown(up, { key: 'Enter', repeat });
    fireEvent(up, event);
    return event.defaultPrevented;
  };
  assert.equal(keyDown(false), false, 'the first press works the button');
  assert.equal(keyDown(true), true);
});

test('each move is announced in a live region that was already on the page', () => {
  editForm(FLOUR, SUGAR, OIL);
  const region = document.querySelector('.form-section [aria-live="polite"]');
  assert.equal(announced(), '');
  press('Move olive oil up');
  assert.equal(announced(), 'Olive oil moved to position 2 of 3');
  press('Move olive oil up');
  assert.equal(announced(), 'Olive oil moved to position 1 of 3');
  assert.ok(region.isConnected);
});

test('the same message twice in a row is new text, so it is announced again', () => {
  editForm(BLANK, { ...BLANK }, OIL);
  press('Move ingredient 1 down');
  const first = document.querySelector('.form-section [aria-live="polite"] p');
  press('Move ingredient 1 down');
  assert.equal(announced(), 'Ingredient 1 moved to position 2 of 3');
  assert.equal(first.isConnected, false);
});

test('blank and repeated ingredients are named by position, so every button has its own name', () => {
  editForm({ ...FLOUR, item: 'Salt' }, BLANK, { ...SUGAR, item: ' salt ' });
  const names = screen.getAllByRole('button', { name: /^Move / }).map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(names, [
    'Move Salt (ingredient 1) up',
    'Move Salt (ingredient 1) down',
    'Move ingredient 2 up',
    'Move ingredient 2 down',
    'Move salt (ingredient 3) up',
    'Move salt (ingredient 3) down',
  ]);
  assert.equal(screen.getAllByRole('button', { name: 'Remove ingredient' }).length, 3);
});

test('only moving a row makes closing ask first; moving it back does not', () => {
  const { closed } = editForm(FLOUR, SUGAR);
  press('Move sugar up');
  fireEvent.click(button('Cancel'));
  assert.equal(confirmQuestions.length, 1);
  assert.deepEqual(closed, []);
  press('Move sugar down');
  fireEvent.click(button('Cancel'));
  assert.equal(confirmQuestions.length, 1, 'the order is the saved one again');
  assert.deepEqual(closed, ['cancel']);
});

test('Save Changes sends the new order with each ingredient\'s own id, without blank rows', async () => {
  const { saved } = editForm(FLOUR, BLANK, OIL);
  press('Move olive oil up');
  assert.deepEqual(items(), ['flour', 'olive oil', ''], 'a blank row counts as a place');
  press('Move olive oil up');
  assert.deepEqual(await savedOnce(saved, 'Save Changes'), [OIL, FLOUR]);
});

test('moving past a blank row only is not an unsaved change: Save would send the same', () => {
  const { closed } = editForm(FLOUR, BLANK);
  press('Move flour down');
  fireEvent.click(button('Cancel'));
  assert.deepEqual(confirmQuestions, []);
  assert.deepEqual(closed, ['cancel']);
});

test('Create Recipe sends the new order', async () => {
  const { saved } = renderForm(null);
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Toast' } });
  fireEvent.change(inputs('ingredientItem')[0], { target: { value: 'bread' } });
  fireEvent.click(button('Add ingredient'));
  fireEvent.change(inputs('ingredientItem')[1], { target: { value: 'butter' } });
  press('Move butter up');
  const sent = await savedOnce(saved, 'Create Recipe');
  assert.deepEqual(sent.map((i) => i.item), ['butter', 'bread']);
});

test('a pasted list the user reordered is theirs: a second paste keeps it or asks first', () => {
  const withoutId = ({ id: _id, ...row }) => row;
  const first = { title: 'Cake', ingredients: [FLOUR, SUGAR].map(withoutId) };
  const drafts = [first, { title: 'Pie' }, { title: 'Tart', ingredients: [withoutId(OIL)] }];
  renderForm(null, () => ({ ok: true, draft: drafts.shift(), warnings: [] }));
  const paste = () => {
    fireEvent.click(button('Paste a recipe'));
    fireEvent.change(document.querySelector('textarea[name="pastedRecipe"]'), { target: { value: 'text' } });
    fireEvent.click(button('Fill in the form'));
  };
  paste();
  press('Move sugar up');
  paste();
  assert.deepEqual(confirmQuestions, []);
  assert.deepEqual(items(), ['sugar', 'flour'], 'a draft without ingredients leaves the reordered list');
  paste();
  assert.deepEqual(confirmQuestions, [
    'Replace what you have already entered (ingredients) with the pasted recipe?',
  ]);
  assert.deepEqual(items(), ['sugar', 'flour']);
});
