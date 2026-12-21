// SaveConflictDialog in a DOM: accessible, both choices wired, Escape returns to the form
// without reaching the form's own Escape handler, and the title is rendered as text.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, Fragment } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { SaveConflictDialog } from '../src/components/SaveConflictDialog.tsx';

afterEach(cleanup);

function renderDialog(overrides = {}) {
  const calls = [];
  const props = {
    recipeTitle: 'Soup',
    busy: false,
    onLoadTheirs: () => calls.push('theirs'),
    onKeepMine: () => calls.push('mine'),
    onDismiss: () => calls.push('dismiss'),
    ...overrides,
  };
  render(h(SaveConflictDialog, props));
  return calls;
}

test('is a labelled, described modal alert dialog that takes focus', () => {
  renderDialog();
  const dialog = screen.getByRole('alertdialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(document.getElementById(dialog.getAttribute('aria-labelledby')).textContent, 'Changed elsewhere');
  assert.match(document.getElementById(dialog.getAttribute('aria-describedby')).textContent, /changed somewhere else/);
  assert.ok(dialog.contains(document.activeElement));
});

test('the two choices call their handlers', () => {
  const calls = renderDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Load their version' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep my changes' }));
  assert.deepEqual(calls, ['theirs', 'mine']);
});

test('both choices are disabled while one is being carried out, and Escape is ignored', () => {
  const calls = renderDialog({ busy: true });
  assert.equal(screen.getByRole('button', { name: 'Load their version' }).disabled, true);
  assert.equal(screen.getByRole('button', { name: 'Keep my changes' }).disabled, true);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.deepEqual(calls, []);
});

test('Escape dismisses the dialog and does not reach the form underneath', () => {
  let formSawEscape = false;
  const formListener = (e) => {
    if (e.key === 'Escape') formSawEscape = true;
  };
  window.addEventListener('keydown', formListener);
  try {
    const calls = renderDialog();
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    assert.deepEqual(calls, ['dismiss']);
    assert.equal(formSawEscape, false);
  } finally {
    window.removeEventListener('keydown', formListener);
  }
});

test('over the real recipe form, Escape dismisses only the dialog: the form stays open', () => {
  const formEvents = [];
  const dialogEvents = [];
  const initial = {
    id: 'r1',
    userId: 'u1',
    title: 'Soup',
    description: '',
    category: 'Dinner',
    difficulty: 'Easy',
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    rating: 0,
    favorite: false,
    tags: [],
    ingredients: [],
    steps: [],
    notes: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  render(
    h(
      Fragment,
      null,
      h(RecipeFormModal, {
        initial,
        saving: false,
        onCancel: () => formEvents.push('cancel'),
        onSubmit: async () => undefined,
      }),
      h(SaveConflictDialog, {
        recipeTitle: 'Soup',
        busy: false,
        onLoadTheirs: () => undefined,
        onKeepMine: () => undefined,
        onDismiss: () => dialogEvents.push('dismiss'),
      })
    )
  );
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.deepEqual(dialogEvents, ['dismiss']);
  assert.deepEqual(formEvents, [], 'the form did not see the Escape');
});

test('the recipe title is shown as text, never parsed as markup', () => {
  renderDialog({ recipeTitle: '<img src=x onerror=alert(1)>' });
  assert.equal(document.querySelector('img'), null);
  assert.match(screen.getByRole('alertdialog').textContent, /<img src=x onerror=alert\(1\)>/);
});
