// The real App in local-preview mode against a scripted API: importing recipes that the list
// already has asks first, so the question is wired into App and not only into the hook.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const originalFetch = globalThis.fetch;
let restoreApi;
/** The titles in each import request. */
let imports;

beforeEach(() => {
  imports = [];
  // The start-up health check, which goes through the global fetch.
  globalThis.fetch = async () => json(200, { storage: 'cosmos' });
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => null,
    retry: {
      fetch: async (_url, init) => {
        if (init.method !== 'POST') {
          return json(200, { storage: 'cosmos', recipes: INITIAL_RECIPES, etags: {}, continuationToken: null });
        }
        const { recipes } = JSON.parse(init.body);
        imports.push(recipes.map((r) => r.title));
        return json(201, { recipes: recipes.map((r, i) => ({ ...INITIAL_RECIPES[0], ...r, id: `new-${i}` })), etags: {} });
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  });
});
afterEach(() => {
  cleanup();
  restoreApi();
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
});

test('importing recipes already in the list asks first, and "Import only what is new" adds only the new ones', async () => {
  render(h(App));
  await screen.findByText(INITIAL_RECIPES[0].title);
  const input = document.querySelector('input[name="importFile"]');
  const file = new File([JSON.stringify([...INITIAL_RECIPES, { title: 'New Pie' }])], 'backup.json', {
    type: 'application/json',
  });
  fireEvent.change(input, { target: { files: [file] } });

  await screen.findByRole('dialog', { name: 'Already in your list' });
  assert.deepEqual(imports, [], 'nothing is sent before the answer');
  assert.ok(screen.getByRole('heading', { name: 'Import only what is new' }));

  fireEvent.click(screen.getByRole('button', { name: 'Import 1 new recipe' }));
  await screen.findByText('New Pie');
  assert.deepEqual(imports, [['New Pie']]);
  await waitFor(() => assert.equal(input.disabled, false));
  assert.equal(screen.queryByRole('dialog') === null, true);
  assert.equal(screen.getAllByText(INITIAL_RECIPES[0].title).length, 1);
});

test("the browser's Back closes the question like Cancel: nothing is imported", async () => {
  // As a new visit: an entry that the app has not marked.
  window.history.pushState(null, '', '/');
  render(h(App));
  await screen.findByText(INITIAL_RECIPES[0].title);
  const input = document.querySelector('input[name="importFile"]');
  const file = new File([JSON.stringify([...INITIAL_RECIPES, { title: 'New Pie' }])], 'backup.json', {
    type: 'application/json',
  });
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByRole('dialog', { name: 'Already in your list' });
  await waitFor(() => assert.equal(window.history.state?.backSteps, 1));

  await act(async () => window.history.back());
  await waitFor(() => assert.equal(input.disabled, false));
  assert.equal(screen.queryByRole('dialog') === null, true);
  assert.deepEqual(imports, []);
  assert.equal(window.history.state?.backSteps, 0);
});
