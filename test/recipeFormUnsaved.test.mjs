// Text still waiting in the recipe form's two paste boxes, and leaving the page with a form open:
// Save includes the quick-paste lines, and nothing typed is thrown away without a question.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';

const realConfirm = window.confirm;
const realConsoleError = console.error;
let confirmAnswer;
let confirmQuestions;
beforeEach(() => {
  confirmAnswer = false;
  confirmQuestions = [];
  window.confirm = (message) => {
    confirmQuestions.push(message);
    return confirmAnswer;
  };
});
afterEach(() => {
  cleanup();
  window.confirm = realConfirm;
  console.error = realConsoleError;
});

function renderForm(onSubmit = async () => undefined, draft = { title: 'Pasted Pie' }) {
  const sent = [];
  const closed = [];
  const { unmount } = render(
    h(RecipeFormModal, {
      initial: null,
      saving: false,
      onCancel: () => closed.push('cancel'),
      onSubmit: async (input) => {
        sent.push(input);
        await onSubmit(sent.length);
      },
      parsePasted: () => ({ ok: true, draft, warnings: [] }),
    })
  );
  return { sent, closed, unmount };
}

const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (name, value) => fireEvent.change(document.querySelector(`[name="${name}"]`), { target: { value } });
const items = () => [...document.querySelectorAll('[name="ingredientItem"]')].map((input) => input.value);
const withoutIds = (ingredients) => ingredients.map(({ amount, unit, item }) => [amount, unit, item]);
const quickPaste = (text) => {
  press('Quick paste list');
  type('bulkIngredients', text);
};
/** Whether the browser would ask before leaving the page. */
const asksOnLeave = () => {
  const event = new window.Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const LINES = '2 tbsp olive oil\r\n\r\n1\u00BD\tcups flour\n<b>salt</b>';

test('Save includes the lines left in the quick-paste box, as Add to ingredients would', async () => {
  const { sent } = renderForm();
  type('title', 'Bread');
  type('ingredientItem', 'yeast');
  quickPaste(LINES);
  press('Create Recipe');
  await waitFor(() => assert.equal(sent.length, 1));
  const saved = withoutIds(sent[0].ingredients);
  assert.deepEqual(saved, [
    ['', '', 'yeast'],
    ['2', 'tbsp', 'olive oil'],
    ['1 1/2', 'cups', 'flour'],
    ['', '', '<b>salt</b>'],
  ]);
  cleanup();

  const appended = renderForm();
  type('title', 'Bread');
  type('ingredientItem', 'yeast');
  quickPaste(LINES);
  press('Add to ingredients');
  press('Create Recipe');
  await waitFor(() => assert.equal(appended.sent.length, 1));
  assert.deepEqual(withoutIds(appended.sent[0].ingredients), saved);
});

test('after a failed save the pasted lines are rows, and saving again sends the very same recipe', async () => {
  console.error = () => undefined; // reportError logs the failure this test causes on purpose.
  const { sent } = renderForm(async (attempt) => {
    if (attempt === 1) throw new Error('The save failed.');
  });
  type('title', 'Bread');
  quickPaste('2 cups flour\nsalt');
  press('Create Recipe');
  await screen.findByText('The save failed.');
  assert.deepEqual(items(), ['flour', 'salt']);
  press('Create Recipe');
  await waitFor(() => assert.equal(sent.length, 2));
  // The ids too: a new recipe's save key is only used again while the input is unchanged.
  assert.deepEqual(sent[1], sent[0]);
});

test('a save the form refuses leaves the text in the quick-paste box', async () => {
  const { sent } = renderForm();
  type('title', '  ');
  quickPaste('2 cups flour');
  press('Create Recipe');
  await screen.findByText('Please enter a recipe title.');
  assert.equal(document.querySelector('[name="bulkIngredients"]').value, '2 cups flour');
  assert.deepEqual([sent, items()], [[], ['']]);
});

test('closing asks first about text in the quick-paste box; blank text is not worth asking about', () => {
  const { closed } = renderForm();
  quickPaste('2 cups flour');
  press('Cancel');
  fireEvent.keyDown(document.querySelector('[name="bulkIngredients"]'), { key: 'Escape' });
  assert.deepEqual(confirmQuestions, Array(2).fill('Discard your changes to this recipe?'));
  assert.deepEqual(closed, []);
  type('bulkIngredients', ' \n ');
  press('Close form');
  assert.equal(confirmQuestions.length, 2);
  assert.deepEqual(closed, ['cancel']);
});

test('Cancel paste drops the text: it is neither saved nor asked about', async () => {
  const { sent, closed } = renderForm();
  quickPaste('2 cups flour');
  press('Cancel paste');
  press('Cancel');
  assert.deepEqual([confirmQuestions, closed], [[], ['cancel']]);
  press('Quick paste list');
  assert.equal(document.querySelector('[name="bulkIngredients"]').value, '');
  type('title', 'Bread');
  press('Create Recipe');
  await waitFor(() => assert.equal(sent.length, 1));
  assert.deepEqual(sent[0].ingredients, []);
});

test('closing asks first about text in the paste-a-recipe box, until pasting is cancelled', () => {
  const { closed } = renderForm();
  press('Paste a recipe');
  type('pastedRecipe', 'Pie. Bake it.');
  press('Close form');
  assert.equal(confirmQuestions.length, 1);
  assert.deepEqual(closed, []);
  press('Cancel pasting');
  press('Close form');
  assert.equal(confirmQuestions.length, 1);
  assert.deepEqual(closed, ['cancel']);
});

const pasteRecipe = () => {
  if (!document.querySelector('[name="pastedRecipe"]')) press('Paste a recipe');
  type('pastedRecipe', 'some recipe text');
  press('Fill in the form');
};
const bulkText = () => document.querySelector('[name="bulkIngredients"]')?.value;

test('a pasted recipe with ingredients asks before replacing the quick-paste lines too', async () => {
  const apples = { amount: '3', unit: '', item: 'apples' };
  const { sent } = renderForm(undefined, { title: 'Pasted Pie', ingredients: [apples] });
  quickPaste('2 cups flour');
  pasteRecipe();
  assert.deepEqual(confirmQuestions, [
    'Replace what you have already entered (ingredients) with the pasted recipe?',
  ]);
  assert.deepEqual([bulkText(), items()], ['2 cups flour', ['']], 'declining changes nothing');

  confirmAnswer = true;
  pasteRecipe();
  assert.deepEqual([bulkText(), items()], [undefined, ['apples']]);
  press('Create Recipe');
  await waitFor(() => assert.equal(sent.length, 1));
  assert.deepEqual(withoutIds(sent[0].ingredients), [['3', '', 'apples']]);
});

test('a pasted recipe without ingredients keeps the quick-paste lines, and says so', async () => {
  const { sent } = renderForm();
  quickPaste('2 cups flour');
  pasteRecipe();
  assert.deepEqual([confirmQuestions, bulkText()], [[], '2 cups flour']);
  assert.match(screen.getByRole('status').textContent, /The ingredients already in the form were kept/);
  press('Create Recipe');
  await waitFor(() => assert.equal(sent.length, 1));
  assert.deepEqual(withoutIds(sent[0].ingredients), [['2', 'cups', 'flour']]);
});

test('filling in the form from a pasted recipe clears the message of a refused link', async () => {
  confirmAnswer = true;
  renderForm(undefined, { title: 'Pasted Pie', sourceUrl: 'https://example.com/pie' });
  type('title', 'Pie');
  type('sourceUrl', 'http://example.com/pie');
  fireEvent.submit(document.querySelector('form'));
  await screen.findByText(/^Source URL must start with https/);
  pasteRecipe();
  const link = document.querySelector('[name="sourceUrl"]');
  assert.deepEqual([link.value, link.getAttribute('aria-invalid')], ['https://example.com/pie', 'false']);
  assert.ok(screen.queryByText(/^Source URL must start with https/) === null);
});

test('a click beside the form asks before dropping what was typed, and does nothing while it saves', () => {
  const closed = [];
  const form = (saving) =>
    h(RecipeFormModal, { initial: null, saving, onCancel: () => closed.push('cancel'), onSubmit: async () => undefined });
  const { rerender } = render(form(false));
  const clickBeside = () => {
    const backdrop = document.querySelector('.modal-backdrop');
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
  };
  type('title', 'Stew');
  clickBeside();
  assert.deepEqual([confirmQuestions.length, closed], [1, []], 'asked, and declining keeps the form open');

  confirmAnswer = true;
  rerender(form(true));
  clickBeside();
  assert.deepEqual([confirmQuestions.length, closed], [1, []], 'a form that is saving neither asks nor closes');
  rerender(form(false));
  clickBeside();
  assert.deepEqual([confirmQuestions.length, closed], [2, ['cancel']], 'agreeing closes it');
});

test('leaving the page asks only while the form holds unsaved changes', () => {
  const { unmount } = renderForm();
  assert.equal(asksOnLeave(), false, 'an untouched form');
  type('title', 'Bread');
  assert.equal(asksOnLeave(), true, 'a typed title');
  type('title', '');
  assert.equal(asksOnLeave(), false, 'the title is as it was');
  quickPaste('2 cups flour');
  assert.equal(asksOnLeave(), true, 'text in the quick-paste box');
  unmount();
  assert.equal(asksOnLeave(), false, 'the form is closed');
});
