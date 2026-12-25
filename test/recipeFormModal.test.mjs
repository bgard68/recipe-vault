// RecipeFormModal in a DOM: a recipe cannot be saved without a title, and typed changes are
// only thrown away after the user confirms, while an untouched form closes without asking.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';

// The form asks with window.confirm before discarding changes. Each test scripts the answer and
// records the questions asked; the real confirm is put back afterwards.
const originalConfirm = window.confirm;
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
  window.confirm = originalConfirm;
});

function renderForm(initial = null) {
  const saved = [];
  const events = [];
  render(
    h(RecipeFormModal, {
      initial,
      saving: false,
      onCancel: () => events.push('cancel'),
      onSubmit: async (input) => {
        saved.push(input);
      },
    })
  );
  const form = document.querySelector('form');
  const titleInput = document.querySelector('input[name="title"]');
  return { saved, events, form, titleInput };
}

// Submits through the form's own handler, so the test reaches the component's title check
// rather than the browser's `required` constraint on the input.
const submit = (form) => fireEvent.submit(form);

test('an empty title is not saved and the form says a title is needed', async () => {
  const { saved, form } = renderForm();
  submit(form);
  await screen.findByText('Please enter a recipe title.');
  assert.deepEqual(saved, []);
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Bread' } });
  assert.equal(screen.queryByText('Please enter a recipe title.'), null, 'gone once there is a title');
});

test('a title of only whitespace is not saved and the form says a title is needed', async () => {
  const { saved, form, titleInput } = renderForm();
  fireEvent.change(titleInput, { target: { value: '   ' } });
  submit(form);
  await screen.findByText('Please enter a recipe title.');
  assert.deepEqual(saved, []);
});

test('with a title the recipe is saved and no title error is shown', async () => {
  const { saved, form, titleInput } = renderForm();
  fireEvent.change(titleInput, { target: { value: 'Rosemary Potatoes' } });
  submit(form);
  await waitFor(() => assert.equal(saved.length, 1));
  assert.equal(saved[0].title, 'Rosemary Potatoes');
  assert.equal(screen.queryByText('Please enter a recipe title.'), null);
});

test('a new http link is not saved and the form says links must be https', async () => {
  const { saved, form, titleInput } = renderForm();
  fireEvent.change(titleInput, { target: { value: 'Soup' } });
  fireEvent.change(document.querySelector('input[name="sourceUrl"]'), { target: { value: 'http://example.com/soup' } });
  submit(form);
  await screen.findByText('Source URL must start with https:// - http links are not accepted.');
  assert.deepEqual(saved, []);
});

test('editing a recipe whose stored links are http still saves them unchanged', async () => {
  const saved = [];
  render(
    h(RecipeFormModal, {
      initial: {
        id: 'r-1',
        userId: 'u',
        title: 'Old Soup',
        description: '',
        category: 'Dinner',
        difficulty: 'Medium',
        prepTime: 10,
        cookTime: 20,
        servings: 4,
        rating: 0,
        favorite: false,
        tags: [],
        ingredients: [],
        steps: [],
        notes: '',
        imageUrl: 'http://example.com/soup.png',
        sourceUrl: 'http://example.com/soup',
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
      saving: false,
      onCancel: () => {},
      onSubmit: async (input) => {
        saved.push(input);
      },
    })
  );
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'New Soup' } });
  fireEvent.submit(document.querySelector('form'));
  await waitFor(() => assert.equal(saved.length, 1));
  assert.equal(saved[0].imageUrl, 'http://example.com/soup.png');
  assert.equal(saved[0].sourceUrl, 'http://example.com/soup');
});

test('cancelling a form with typed changes asks first, and declining keeps the form open', () => {
  const { events, titleInput } = renderForm();
  fireEvent.change(titleInput, { target: { value: 'Half-typed' } });
  confirmAnswer = false;
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.equal(confirmQuestions.length, 1);
  assert.match(confirmQuestions[0], /Discard your changes/);
  assert.deepEqual(events, [], 'the form was not closed');
  assert.equal(titleInput.value, 'Half-typed', 'the typed text is still there');
});

test('cancelling a form with typed changes asks first, and accepting closes it', () => {
  const { events, titleInput } = renderForm();
  fireEvent.change(titleInput, { target: { value: 'Half-typed' } });
  confirmAnswer = true;
  fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
  assert.equal(confirmQuestions.length, 1);
  assert.deepEqual(events, ['cancel']);
});

test('closing an untouched form closes it without asking', () => {
  const { events } = renderForm();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  assert.deepEqual(confirmQuestions, []);
  assert.deepEqual(events, ['cancel', 'cancel']);
});

// A saved recipe opened for editing. Two ingredients share an id on purpose: ids come from
// stored or imported data, so the form cannot rely on them being unique.
function savedRecipe() {
  return {
    id: 'recipe-1',
    userId: 'user-1',
    title: 'Pancakes',
    description: 'Fluffy.',
    category: 'Breakfast',
    difficulty: 'Easy',
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    rating: 3,
    favorite: false,
    tags: ['brunch', 'sweet'],
    ingredients: [
      { id: 'ing-dup', amount: '1', unit: 'cup', item: 'flour' },
      { id: 'ing-dup', amount: '2', unit: 'tbsp', item: 'sugar' },
      { id: 'ing-3', amount: '1', unit: '', item: 'egg' },
    ],
    steps: ['Mix', 'Rest', 'Fry'],
    notes: '',
    imageUrl: '',
    sourceUrl: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const stepAreas = () => [...document.querySelectorAll('textarea[name="step"]')];
const ingredientItems = () => [...document.querySelectorAll('input[name="ingredientItem"]')];

// Identity is checked as a boolean: a failing assert.equal on two DOM nodes makes node:assert
// inspect the whole happy-dom tree for its message, which hangs the file instead of failing.
const sameNode = (actual, expected, message) => assert.ok(actual === expected, message);

test('closing an untouched edit form closes it without asking', () => {
  const { events } = renderForm(savedRecipe());
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.deepEqual(confirmQuestions, []);
  assert.deepEqual(events, ['cancel']);
});

test('changing the star rating counts as an unsaved change', () => {
  const { events } = renderForm();
  fireEvent.click(screen.getByRole('button', { name: 'Set rating to 4' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.equal(confirmQuestions.length, 1, 'closing asked before discarding the rating');
  assert.deepEqual(events, [], 'the form was not closed');
});

test('removing a step counts as an unsaved change', () => {
  const { events } = renderForm(savedRecipe());
  fireEvent.click(screen.getByRole('button', { name: 'Remove step 2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
  assert.equal(confirmQuestions.length, 1, 'closing asked before discarding the removal');
  assert.deepEqual(events, []);
});

test('removing an ingredient counts as an unsaved change', () => {
  const { events } = renderForm(savedRecipe());
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove ingredient' })[2]);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  assert.equal(confirmQuestions.length, 1, 'closing asked before discarding the removal');
  assert.deepEqual(events, []);
});

test('removing a middle step keeps each remaining step in its own text box', () => {
  renderForm(savedRecipe());
  const [mix, rest, fry] = stepAreas();
  fireEvent.click(screen.getByRole('button', { name: 'Remove step 2' }));
  assert.deepEqual(stepAreas().map((t) => t.value), ['Mix', 'Fry']);
  sameNode(stepAreas()[0], mix, 'the first step kept its text box');
  sameNode(stepAreas()[1], fry, 'the last step kept its text box (focus and caret go with it)');
  assert.equal(rest.isConnected, false, 'the removed step took its own text box with it');
});

test('ingredients sharing an id are still edited and removed one row at a time', () => {
  renderForm(savedRecipe());
  const [flour, sugar, egg] = ingredientItems();
  fireEvent.change(sugar, { target: { value: 'brown sugar' } });
  assert.deepEqual(ingredientItems().map((i) => i.value), ['flour', 'brown sugar', 'egg']);
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove ingredient' })[1]);
  assert.deepEqual(ingredientItems().map((i) => i.value), ['flour', 'egg']);
  sameNode(ingredientItems()[0], flour, 'the first ingredient kept its inputs');
  sameNode(ingredientItems()[1], egg, 'the last ingredient kept its inputs');
});

test('the row keys stay in the form: the saved input is exactly the recipe fields', async () => {
  const { saved, form } = renderForm(savedRecipe());
  const [mix] = stepAreas();
  fireEvent.change(mix, { target: { value: '  Mix well  ' } });
  submit(form);
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0], {
    title: 'Pancakes',
    description: 'Fluffy.',
    category: 'Breakfast',
    difficulty: 'Easy',
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    rating: 3,
    favorite: false,
    tags: ['brunch', 'sweet'],
    ingredients: [
      { id: 'ing-dup', amount: '1', unit: 'cup', item: 'flour' },
      { id: 'ing-dup', amount: '2', unit: 'tbsp', item: 'sugar' },
      { id: 'ing-3', amount: '1', unit: '', item: 'egg' },
    ],
    steps: ['Mix well', 'Rest', 'Fry'],
    notes: '',
    imageUrl: '',
    sourceUrl: '',
  });
});
