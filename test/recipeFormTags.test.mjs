// The recipe form's tag limit: the API keeps the first 12 tags and drops the rest without a word,
// so the form says so at the field and Save waits until there are no more than 12.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { RECIPE_LIMITS } from '../src/utils/pastedLimits.ts';

afterEach(cleanup);

const tags = (count) => Array.from({ length: count }, (_, i) => `tag${i + 1}`);

function renderForm() {
  const saved = [];
  render(
    h(RecipeFormModal, {
      saving: false,
      onCancel: () => {},
      onSubmit: async (input) => {
        saved.push(input);
      },
    })
  );
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Soup' } });
  const input = screen.getByRole('textbox', { name: 'Tags' });
  return {
    saved,
    input,
    type: (value) => fireEvent.change(input, { target: { value } }),
    remove: (tag) => fireEvent.click(screen.getByRole('button', { name: `Remove ${tag}` })),
    // The button, not the form's submit event: only the button makes the browser check the fields.
    save: () => fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' })),
  };
}

test('12 tags are saved without a message; repeats and blanks do not count', async () => {
  const { saved, input, type, save } = renderForm();
  type([...tags(RECIPE_LIMITS.MaxTags), 'TAG1', ' tag2 ', '', ' '].join(','));
  assert.equal(screen.queryByRole('alert'), null);
  assert.equal(input.getAttribute('aria-invalid'), 'false');
  save();
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, tags(RECIPE_LIMITS.MaxTags));
});

test('more than 12 tags: the field says how many to remove, and nothing is saved until then', async () => {
  const { saved, input, type, remove, save } = renderForm();
  // The last one is still text in the field, and counts.
  type(tags(14).join(', '));
  assert.equal(input.value, 'tag14');
  const message = 'A recipe can have 12 tags at most. Remove 2 to save it.';
  const alert = screen.getByRole('alert');
  assert.equal(alert.textContent, message);
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  const hint = screen.getByText('Type a tag or a holiday, like Christmas.');
  assert.equal(input.getAttribute('aria-describedby'), `${alert.id} ${hint.id}`, 'the message first');
  assert.equal(input.validationMessage, message);
  save();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(saved, []);

  type('');
  assert.equal(screen.getByRole('alert').textContent, 'A recipe can have 12 tags at most. Remove 1 to save it.');

  remove('tag13');
  assert.equal(screen.queryByRole('alert'), null);
  assert.equal(input.getAttribute('aria-invalid'), 'false');
  assert.equal(input.getAttribute('aria-describedby'), hint.id);
  assert.equal(input.validationMessage, '');
  save();
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, tags(12));
});
