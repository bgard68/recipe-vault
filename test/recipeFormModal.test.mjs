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

function renderForm() {
  const saved = [];
  const events = [];
  render(
    h(RecipeFormModal, {
      initial: null,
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
