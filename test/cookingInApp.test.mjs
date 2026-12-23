// The real App, in local-preview mode against a scripted API, gives the recipe window the memory
// that keeps the ticks and servings while the page is open and drops them at sign-out.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const SOUP = {
  id: 'soup', userId: 'local-preview', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy',
  prepTime: 5, cookTime: 10, servings: 2, rating: 0, favorite: false, tags: [], notes: '',
  ingredients: [{ id: 'a', amount: '1', unit: 'cup', item: 'stock' }], steps: ['Chop', 'Boil'],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

const originalFetch = globalThis.fetch;
let restores;
beforeEach(() => {
  globalThis.fetch = async () => json({ storage: 'cosmos' });
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  const deps = {
    getToken: async () => null,
    retry: {
      fetch: async () => json({ storage: 'cosmos', recipes: [SOUP], etags: {}, continuationToken: null }),
      sleep: async () => undefined,
      random: () => 0,
    },
  };
  restores = [replaceApiDependenciesForTests(deps), replaceKitchenDependenciesForTests(deps)];
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
});

const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const openSoup = async () => fireEvent.click(await screen.findByRole('button', { name: 'Soup' }));
const shown = () => [
  document.querySelector('input[name="ingredientDone"]').checked,
  [...document.querySelectorAll('.step-row')].map((step) => step.getAttribute('aria-pressed')),
  document.querySelector('.scaler-controls strong').textContent,
];

test('a recipe opened again is as it was left, until the user signs out', async () => {
  render(h(App));
  await openSoup();
  fireEvent.click(document.querySelector('input[name="ingredientDone"]'));
  click(/Boil/);
  click('Increase servings');
  const left = [true, ['false', 'true'], '3'];
  assert.deepEqual(shown(), left);
  click('Close');
  assert.equal(screen.queryByRole('dialog'), null);
  await openSoup();
  assert.deepEqual(shown(), left);
  click('Close');

  fireEvent.click(document.querySelector('header button[aria-label="Sign out"]'));
  fireEvent.click(await screen.findByRole('button', { name: /Open Local Kitchen Preview/ }));
  await openSoup();
  assert.deepEqual(shown(), [false, ['false', 'false'], '2']);
});
