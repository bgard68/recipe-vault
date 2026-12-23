// What assistive technology is told: errors are announced and brought into view, every field has
// a name, and the filters and rating stars say which one is on.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { AppHeader } from '../src/components/AppHeader.tsx';
import { AuthScreen } from '../src/components/AuthScreen.tsx';
import { RecipeDetailIntro } from '../src/components/RecipeDetailIntro.tsx';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { RecipeToolbar } from '../src/components/RecipeToolbar.tsx';
import { SecurityModal } from '../src/components/SecurityModal.tsx';

const noop = () => undefined;
const realScrollIntoView = Element.prototype.scrollIntoView;
const realConsoleError = console.error;
let scrolledTo;

beforeEach(() => {
  scrolledTo = [];
  Element.prototype.scrollIntoView = function () {
    scrolledTo.push(this.textContent);
  };
});
afterEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = realScrollIntoView;
  console.error = realConsoleError;
});

const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

function renderForm(onSubmit = async () => undefined) {
  render(h(RecipeFormModal, { initial: null, saving: false, onCancel: noop, onSubmit }));
  return document.querySelector('form');
}

test('a form error is announced and scrolled into view, again each time Save fails', async () => {
  const form = renderForm();
  fireEvent.submit(form);
  assert.equal((await screen.findByRole('alert')).textContent, 'Please enter a recipe title.');
  // The scroll runs in an effect, which can come just after the alert appears.
  await waitFor(() => assert.deepEqual(scrolledTo, ['Please enter a recipe title.']));
  fireEvent.submit(form);
  await waitFor(() => assert.equal(scrolledTo.length, 2));
});

test('a failed save is announced and scrolled into view', async () => {
  console.error = noop; // reportError logs the failure this test causes on purpose.
  const form = renderForm(async () => {
    throw new Error('The save failed.');
  });
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Soup' } });
  fireEvent.submit(form);
  assert.equal((await screen.findByRole('alert')).textContent, 'The save failed.');
  await waitFor(() => assert.deepEqual(scrolledTo, ['The save failed.']));
});

test('a failed sign-in is announced', async () => {
  console.error = noop; // As above.
  const signIn = {
    entraConfigured: true,
    signInWithEntra: async () => {
      throw new Error('No sign-in today.');
    },
    enterLocalPreview: noop,
    isSignInTimedOut: () => false,
  };
  render(h(AuthScreen, { storageMode: 'cosmos', signIn, onAuthenticated: noop }));
  fireEvent.click(screen.getByRole('button', { name: /Sign In/ }));
  assert.equal((await screen.findByRole('alert')).textContent, 'No sign-in today.');
});

test('a failed token refresh is announced', async () => {
  console.error = noop; // As above.
  const session = {
    userId: 'u',
    email: 'u@example.test',
    displayName: 'U',
    provider: 'entra-external-id',
    storage: 'cosmos',
    tokenExpiresAt: null,
  };
  const onRefreshToken = async () => {
    throw new Error('No refresh today.');
  };
  render(h(SecurityModal, { session, onClose: noop, onRefreshToken, onSessionUpdated: noop, onSignOut: noop, onDeleteAllData: noop }));
  fireEvent.click(screen.getByRole('button', { name: 'Renew Sign-In' }));
  assert.equal((await screen.findByRole('alert')).textContent, 'No refresh today.');
});

test('step boxes, the paste box and the import file input have names', () => {
  renderForm();
  fireEvent.click(screen.getByRole('button', { name: /Add step/ }));
  assert.equal(screen.getByLabelText('Step 1').tagName, 'TEXTAREA');
  assert.equal(screen.getByLabelText('Step 2').tagName, 'TEXTAREA');
  fireEvent.click(screen.getByRole('button', { name: 'Quick paste list' }));
  assert.equal(screen.getByLabelText(/one per line/).getAttribute('name'), 'bulkIngredients');
  cleanup();

  render(h(AppHeader, { storageMode: 'cosmos', theme: 'light', importing: false, fileInputRef: { current: null } }));
  assert.equal(screen.getByLabelText('Recipe JSON file to import').getAttribute('type'), 'file');
});

test('the filters say which type is chosen and whether favorites is on', () => {
  render(h(RecipeToolbar, { displayName: 'U', recipeCount: 0, favoriteCount: 0, search: '', category: 'Dinner', favoritesOnly: true, sortBy: 'updated', onSearchChange: noop, onSortChange: noop }));
  // Before the choices are open, each chosen filter has a button that says so.
  assert.ok(['Remove Dinner filter', 'Remove Favorites filter'].every((name) => screen.getByRole('button', { name })));
  fireEvent.click(screen.getByRole('searchbox', { name: 'Search recipes' }));
  const types = within(screen.getByRole('group', { name: 'Type' }));
  // Only the chosen one, and not another type.
  assert.deepEqual(types.getAllByRole('button', { pressed: true }).map((type) => type.textContent), ['Dinner']);
  assert.ok(types.getByRole('button', { name: 'Breakfast', pressed: false }));
  assert.equal(pressed('Favorites'), 'true');
});

test('only the star for the current rating is pressed, in the form and in the recipe', () => {
  renderForm();
  fireEvent.click(screen.getByRole('button', { name: 'Set rating to 3' }));
  assert.deepEqual([2, 3, 4].map((n) => pressed(`Set rating to ${n}`)), ['false', 'true', 'false']);
  cleanup();

  const recipe = { id: 'r', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy', prepTime: 1, cookTime: 1, servings: 2, rating: 4, favorite: false, tags: [], ingredients: [], steps: [], notes: '', imageUrl: '', sourceUrl: '' };
  render(h(RecipeDetailIntro, { recipe, servings: 2, setServings: noop, onRate: noop }));
  assert.deepEqual([3, 4, 5].map((n) => pressed(`Rate ${n} stars`)), ['false', 'true', 'false']);
});
