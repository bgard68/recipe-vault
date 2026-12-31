// After a paste, the form names the category and difficulty it shows without the recipe having given
// them, together with the times and servings.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';

afterEach(cleanup);

const FULL = { title: 'Plum Pie', category: 'Dessert', difficulty: 'Easy', prepTime: 5, cookTime: 30, servings: 6, steps: ['Bake'] };
const without = (...names) => Object.fromEntries(Object.entries(FULL).filter(([name]) => !names.includes(name)));

function renderForm(...drafts) {
  render(
    h(RecipeFormModal, {
      initial: null,
      saving: false,
      onCancel: () => {},
      onSubmit: async () => {},
      parsePasted: () => ({ ok: true, draft: drafts.shift(), warnings: [] }),
    })
  );
}
const field = (name) => document.querySelector(`[name="${name}"]`);
function paste() {
  fireEvent.click(screen.getByRole('button', { name: 'Paste a recipe' }));
  fireEvent.change(screen.getByLabelText('Recipe text'), { target: { value: 'a recipe' } });
  fireEvent.click(screen.getByRole('button', { name: 'Fill in the form' }));
}
const notes = () => [...screen.getByRole('status').querySelectorAll('li')].map((li) => li.textContent);

for (const [missing, note] of [
  [['category'], 'Not found in the recipe: category. The value in the form is not from the recipe, so please check it.'],
  [
    ['category', 'difficulty', 'prepTime', 'cookTime', 'servings'],
    'Not found in the recipe: category, difficulty, prep time, cook time and servings. The values in the form are not from the recipe, so please check them.',
  ],
]) {
  test(`a recipe without ${missing.join(', ')} says so in one note`, () => {
    renderForm(without(...missing));
    paste();
    assert.deepEqual(notes(), [note]);
  });
}

test('a category and difficulty the user has set are not named', () => {
  renderForm(without('category', 'difficulty'));
  fireEvent.change(field('category'), { target: { value: 'Snack' } });
  fireEvent.change(field('difficulty'), { target: { value: 'Hard' } });
  paste();
  assert.deepEqual(notes(), []);
  assert.deepEqual([field('category').value, field('difficulty').value], ['Snack', 'Hard']);
});

test('the ones the last paste set are named again when the next recipe lacks them', () => {
  renderForm(FULL, without('category'));
  paste();
  assert.deepEqual(notes(), []);
  paste();
  assert.deepEqual(notes(), ['Not found in the recipe: category. The value in the form is not from the recipe, so please check it.']);
  assert.equal(field('category').value, 'Dinner');
});
