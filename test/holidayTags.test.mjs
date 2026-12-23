// The holidays under the recipe form's tag field: a tap adds the tag to the text or takes it out,
// and leaves everything else the user typed as it was.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { HOLIDAYS, holidayOf } from '../src/utils/holidays.ts';
import { toggleHoliday } from '../src/utils/holidayTags.ts';
import { RECIPE_LIMITS } from '../src/utils/pastedLimits.ts';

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

const toggle = (text, tag = 'christmas') => toggleHoliday(text, holidayOf(tag));

test('a holiday is added after the last tag, and taking it out gives back the text as it was', () => {
  for (const [text, added] of [
    ['', 'christmas'],
    ['soup', 'soup, christmas'],
    ['Soup,vegan', 'Soup,vegan, christmas'],
    ['soup, veg', 'soup, veg, christmas'],
    ['soup,', 'soup, christmas,'],
    ['soup, ', 'soup, christmas, '],
    [' One  Pot , ,soup ', ' One  Pot , ,soup , christmas'],
    ['christmas cookies', 'christmas cookies, christmas'],
  ]) {
    assert.equal(toggle(text), added);
    assert.equal(toggle(added), text);
  }
});

test('text without any tag gets the holiday without a comma before it', () => {
  assert.equal(toggle('  '), 'christmas');
  assert.equal(toggle(', '), 'christmas, ');
});

test('a holiday is taken out from any place, in every spelling it was typed in', () => {
  for (const [text, rest] of [
    ['christmas, Soup, vegan', 'Soup, vegan'],
    ['Soup, #Christmas, vegan', 'Soup, vegan'],
    ['Soup,CHRISTMAS,vegan, ', 'Soup,vegan, '],
    ['Christmas, Soup, #christmas', 'Soup'],
    [' christmas ', ''],
  ]) {
    assert.equal(toggle(text), rest);
  }
  assert.equal(toggle("New Years, soup, new year\u2019s, easter", "new year's"), 'soup, easter');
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
  const input = screen.getByLabelText('Tags (comma-separated)');
  return { saved, closed, input, type: (value) => fireEvent.change(input, { target: { value } }) };
}

const holidays = () => within(screen.getByRole('group', { name: 'Holidays' }));
const tap = (name) => fireEvent.click(holidays().getByRole('button', { name }));
const chosen = () => holidays().queryAllByRole('button', { pressed: true }).map((button) => button.textContent);
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));

test('the form offers every holiday, and a tapped one is saved as a tag', async () => {
  const { saved, input, type } = renderForm();
  assert.deepEqual(holidays().getAllByRole('button').map((button) => button.textContent), HOLIDAYS.map(({ name }) => name));
  type('Vegan');
  tap("New Year's");
  tap('Easter');
  assert.equal(input.value, "Vegan, new year's, easter");
  tap('Easter');
  assert.equal(input.value, "Vegan, new year's");
  assert.deepEqual(saved, [], 'a tap does not submit the form');
  press('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, ['vegan', "new year's"]);
});

test('a holiday typed by hand shows as chosen, by more than its colour', () => {
  const { type } = renderForm();
  assert.deepEqual(chosen(), []);
  type('#Christmas, soup, New Years');
  assert.deepEqual(chosen(), ["New Year's", 'Christmas']);
  const iconOf = (name) => holidays().getByRole('button', { name }).querySelector('svg').innerHTML;
  assert.equal(iconOf('Christmas'), iconOf("New Year's"));
  assert.notEqual(iconOf('Christmas'), iconOf('Easter'));
});

test('a holiday over the limit is added, and the form asks to remove one before it saves', async () => {
  const { saved, input, type } = renderForm();
  const full = Array.from({ length: RECIPE_LIMITS.MaxTags }, (_, i) => `tag${i + 1}`);
  type(full.join(', '));
  tap('Easter');
  const message = 'A recipe can have 12 tags at most. Remove 1 to save it.';
  assert.equal(screen.getByRole('alert').textContent, message);
  assert.equal(input.validationMessage, message);
  press('Create Recipe');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(saved, []);

  tap('Easter');
  assert.equal(screen.queryByRole('alert'), null);
  press('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, full);
});

test('closing asks about a tapped holiday, and no longer once it is taken out again', () => {
  const { closed } = renderForm();
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: '' } });
  tap('Easter');
  press('Cancel');
  assert.deepEqual([confirmQuestions, closed], [['Discard your changes to this recipe?'], []]);
  tap('Easter');
  press('Cancel');
  assert.deepEqual([confirmQuestions.length, closed], [1, ['cancel']]);
});

test('a pasted recipe shows its holidays, and the next paste asks before replacing a tapped one', () => {
  const drafts = [
    { title: 'Pie', tags: ['dessert', 'thanksgiving'] },
    { title: 'Ham', tags: ['easter'] },
    { title: 'Ham', tags: ['easter'] },
  ];
  const { input } = renderForm({ parsePasted: () => ({ ok: true, draft: drafts.shift(), warnings: [] }) });
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: '' } });
  const paste = () => {
    if (!document.querySelector('[name="pastedRecipe"]')) press('Paste a recipe');
    fireEvent.change(document.querySelector('[name="pastedRecipe"]'), { target: { value: 'some text' } });
    press('Fill in the form');
  };
  paste();
  assert.deepEqual(chosen(), ['Thanksgiving']);
  tap('Christmas');
  paste();
  assert.deepEqual(confirmQuestions, ['Replace what you have already entered (tags) with the pasted recipe?']);
  assert.equal(input.value, 'dessert, thanksgiving, christmas');

  tap('Christmas');
  paste();
  assert.equal(confirmQuestions.length, 1, 'the tags are as they were pasted');
  assert.deepEqual([input.value, chosen()], ['easter', ['Easter']]);
});
