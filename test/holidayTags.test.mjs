// The holidays in the recipe form's tag box: typing finds them by name, one is added after the other
// tags in the spelling it is stored in, and it is taken out in every spelling.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { HOLIDAYS } from '../src/utils/holidays.ts';
import { RECIPE_LIMITS } from '../src/utils/pastedLimits.ts';
import { withTyped } from '../src/utils/typedTags.ts';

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

function renderForm(props = {}) {
  const saved = [];
  const closed = [];
  render(
    h(RecipeFormModal, {
      saving: false,
      onCancel: () => closed.push('cancel'),
      onSubmit: async (input) => {
        saved.push(input);
      },
      ...props,
    })
  );
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Soup' } });
  const input = screen.getByRole('textbox', { name: 'Tags' });
  return { saved, closed, input, type: (value) => fireEvent.change(input, { target: { value } }) };
}

const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
/** The tags in the box, as their remove buttons name them. */
const picked = () =>
  within(screen.getByRole('group', { name: 'Chosen tags' }))
    .queryAllByRole('button', { name: /^Remove / })
    .map((chip) => chip.getAttribute('aria-label').slice('Remove '.length));
const offered = () => {
  const panel = screen.queryByRole('group', { name: 'Matching tags' });
  return panel ? within(panel).getAllByRole('button').map((button) => button.textContent) : [];
};
const recipeWith = (tags) => ({
  id: 'r1',
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 1,
  cookTime: 1,
  servings: 2,
  rating: 0,
  favorite: false,
  tags,
  ingredients: [],
  steps: [],
  notes: '',
});

test('a holiday is added after the last tag, and taking it out gives back the tags as they were', () => {
  for (const [tags, added] of [
    [[], ['christmas']],
    [['soup'], ['soup', 'christmas']],
    [['soup', 'vegan'], ['soup', 'vegan', 'christmas']],
    [['one  pot', 'soup'], ['one  pot', 'soup', 'christmas']],
    [['christmas cookies'], ['christmas cookies', 'christmas']],
  ]) {
    const { type } = renderForm({ initial: recipeWith(tags) });
    assert.deepEqual(picked(), tags);
    type('chris');
    press('Christmas');
    assert.deepEqual(picked(), added);
    press('Remove christmas');
    assert.deepEqual(picked(), tags);
    press('Cancel');
    assert.deepEqual(confirmQuestions, [], 'nothing is changed');
    cleanup();
  }
});

test('blanks and commas around a holiday add nothing', () => {
  assert.deepEqual(withTyped([], '  christmas', []), ['christmas']);
  assert.deepEqual(withTyped([], ', christmas , ,', []), ['christmas']);
  assert.deepEqual(withTyped(['soup'], ' , ', []), ['soup']);
});

test('a holiday is taken out from any place, in every spelling it was saved in', () => {
  for (const [tags, chip, rest] of [
    [['christmas', 'soup', 'vegan'], 'christmas', ['soup', 'vegan']],
    [['soup', '#christmas', 'vegan'], '#christmas', ['soup', 'vegan']],
    [['soup', 'CHRISTMAS', 'vegan'], 'christmas', ['soup', 'vegan']],
    [['christmas', 'soup', '#christmas'], 'christmas', ['soup']],
    [['christmas'], 'christmas', []],
    [['new years', 'soup', 'new year\u2019s', 'easter'], 'new years', ['soup', 'easter']],
  ]) {
    renderForm({ initial: recipeWith(tags) });
    press(`Remove ${chip}`);
    assert.deepEqual(picked(), rest);
    cleanup();
  }
});

test('typing offers every holiday by its name, and a tapped one is saved as its tag', async () => {
  const { saved, type } = renderForm();
  assert.deepEqual(offered(), []);
  for (const { name, tag } of HOLIDAYS) {
    type(name);
    assert.deepEqual(offered(), [name]);
    press(name);
    assert.deepEqual(picked(), [tag]);
    press(`Remove ${tag}`);
  }
  type('Vegan,');
  type('new y');
  press("New Year's");
  type('east');
  press('Easter');
  assert.deepEqual(picked(), ['vegan', "new year's", 'easter']);
  press('Remove easter');
  assert.deepEqual(picked(), ['vegan', "new year's"]);
  assert.deepEqual(saved, [], 'a tap does not submit the form');
  press('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, ['vegan', "new year's"]);
});

test('a holiday typed by hand is the same tag: shown by its name, and not offered again', () => {
  const { type } = renderForm();
  type('#Christmas, soup, New Years,');
  assert.deepEqual(picked(), ['christmas', 'soup', "new year's"]);
  assert.equal(screen.getByRole('button', { name: 'Remove christmas' }).textContent, 'Christmas');
  assert.equal(screen.getByRole('button', { name: 'Remove soup' }).textContent, '#soup');
  type('christmas');
  assert.deepEqual(offered(), []);
  type('new year\u2019s');
  assert.deepEqual(offered(), []);
  type('easter');
  assert.deepEqual(offered(), ['Easter']);
});

test('a holiday over the limit is added, and the form asks to remove one before it saves', async () => {
  const { saved, input, type } = renderForm();
  const full = Array.from({ length: RECIPE_LIMITS.MaxTags }, (_, i) => `tag${i + 1}`);
  type(`${full.join(', ')},`);
  type('east');
  press('Easter');
  assert.deepEqual(picked(), [...full, 'easter']);
  const message = 'A recipe can have 12 tags at most. Remove 1 to save it.';
  assert.equal(screen.getByRole('alert').textContent, message);
  assert.equal(input.validationMessage, message);
  press('Create Recipe');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(saved, []);

  press('Remove easter');
  assert.equal(screen.queryByRole('alert'), null);
  press('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, full);
});

test('closing asks about a tapped holiday, and no longer once it is taken out again', () => {
  const { closed, type } = renderForm();
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: '' } });
  type('east');
  press('Easter');
  press('Cancel');
  assert.deepEqual([confirmQuestions, closed], [['Discard your changes to this recipe?'], []]);
  press('Remove easter');
  press('Cancel');
  assert.deepEqual([confirmQuestions.length, closed], [1, ['cancel']]);
});

test('a pasted recipe shows its holidays, and the next paste asks before replacing a tapped one', () => {
  const drafts = [
    { title: 'Pie', tags: ['dessert', 'thanksgiving'] },
    { title: 'Ham', tags: ['easter'] },
    { title: 'Ham', tags: ['easter'] },
  ];
  const { type } = renderForm({ parsePasted: () => ({ ok: true, draft: drafts.shift(), warnings: [] }) });
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: '' } });
  const paste = () => {
    if (!document.querySelector('[name="pastedRecipe"]')) press('Paste a recipe');
    fireEvent.change(document.querySelector('[name="pastedRecipe"]'), { target: { value: 'some text' } });
    press('Fill in the form');
  };
  paste();
  assert.deepEqual(picked(), ['dessert', 'thanksgiving']);
  assert.equal(screen.getByRole('button', { name: 'Remove thanksgiving' }).textContent, 'Thanksgiving');
  type('chr');
  press('Christmas');
  paste();
  assert.deepEqual(confirmQuestions, ['Replace what you have already entered (tags) with the pasted recipe?']);
  assert.deepEqual(picked(), ['dessert', 'thanksgiving', 'christmas']);

  press('Remove christmas');
  paste();
  assert.equal(confirmQuestions.length, 1, 'the tags are as they were pasted');
  assert.deepEqual(picked(), ['easter']);
  assert.equal(screen.getByRole('button', { name: 'Remove easter' }).textContent, 'Easter');
});
