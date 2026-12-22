// The real App in local-preview mode against a scripted API: what waits while the recipe list is
// loading, so that a load can neither undo a newer change nor be exported half done, and Edit
// waiting for a favorite change of the same recipe.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';

const RECIPE = {
  id: 'r1',
  userId: 'local-dev-user',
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

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const listAnswer = () => json(200, { storage: 'cosmos', recipes: [RECIPE], etags: { r1: '"v1"' }, continuationToken: null });

const originalFetch = globalThis.fetch;
const originalError = console.error;
let restoreApi;
/** Requests waiting for the test's answer, oldest first. */
let pending;

beforeEach(() => {
  pending = [];
  console.error = () => undefined; // Failed loads and deletes are logged by design.
  // The start-up health check, which goes through the global fetch.
  globalThis.fetch = async () => json(200, { storage: 'cosmos' });
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => null,
    retry: {
      fetch: (url, init) =>
        new Promise((resolve, reject) => {
          const headers = new Headers(init.headers);
          const [key, ifMatch] = [headers.get('Idempotency-Key'), headers.get('If-Match')];
          pending.push({ method: init.method ?? 'GET', url, key, ifMatch, resolve, signal: init.signal });
          init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        }),
      sleep: async () => undefined,
      random: () => 0,
    },
  });
});
afterEach(() => {
  cleanup();
  restoreApi();
  globalThis.fetch = originalFetch;
  console.error = originalError;
  sessionStorage.clear();
});

/** Waits for the next request, which must use `method`, and returns it unanswered. */
async function nextRequest(method) {
  await waitFor(() => assert.ok(pending.length > 0, `no ${method} was sent`));
  const request = pending.shift();
  assert.equal(request.method, method);
  return request;
}
const answer = (request, response) => act(async () => request.resolve(response));
const button = (name) => screen.getByRole('button', { name });
const disabled = () =>
  Object.fromEntries(
    [
      ['export', 'Export recipes'],
      ['import', 'Import recipes'],
      ['restore', 'Restore sample recipes'],
      ['new', 'New Recipe'],
    ].map(([key, name]) => [key, button(name).disabled])
  );
const fileInputDisabled = () => document.querySelector('input[name="importFile"]').disabled;

const ALL = { export: true, import: true, restore: true, new: true };
const NONE = { export: false, import: false, restore: false, new: false };

test('while the list loads, export, import, restore and new wait; a loaded list enables them', async () => {
  render(h(App));
  const load = await nextRequest('GET');
  assert.deepEqual(disabled(), ALL);
  assert.equal(fileInputDisabled(), true, 'the file input is reachable by keyboard');
  await answer(load, listAnswer());
  assert.deepEqual(disabled(), NONE);
  assert.equal(fileInputDisabled(), false);
});

test('after a failed load only export stays disabled, until a retry succeeds', async () => {
  render(h(App));
  await answer(await nextRequest('GET'), json(500, { error: 'Down.' }));
  assert.deepEqual(disabled(), { ...NONE, export: true });
  fireEvent.click(button('Try again'));
  await answer(await nextRequest('GET'), listAnswer());
  assert.deepEqual(disabled(), NONE);
});

function pickBackup() {
  const file = new File([JSON.stringify([{ title: 'Pie' }])], 'backup.json', { type: 'application/json' });
  fireEvent.change(document.querySelector('input[name="importFile"]'), { target: { files: [file] } });
}

/** Opens the delete-all dialog and types the confirmation. */
function openDeleteAll() {
  fireEvent.click(button('Account'));
  fireEvent.click(button(/Delete My Data/));
  fireEvent.click(screen.getByRole('checkbox', { name: /^Recipes/ }));
  fireEvent.change(document.querySelector('input[name="confirmDeleteAll"]'), { target: { value: 'DELETE' } });
}

test('a load started while delete-all runs is dropped when it succeeds, and so are the import keys', async () => {
  render(h(App));
  await answer(await nextRequest('GET'), json(500, { error: 'Down.' }));
  pickBackup();
  const failed = await nextRequest('POST');
  await answer(failed, json(500, { error: 'Down.' }));

  openDeleteAll();
  await waitFor(() => assert.equal(button('Delete recipes').disabled, false));
  fireEvent.click(button('Delete recipes'));
  const deletion = await nextRequest('DELETE');
  fireEvent.click(button('Try again'));
  const load = await nextRequest('GET');
  await answer(deletion, json(200, { deletedCount: 1, deletedParts: ['recipes'] }));
  assert.equal(load.signal.aborted, true);
  assert.ok(screen.getByText('No recipes found'), 'no longer loading');

  pickBackup();
  assert.notEqual((await nextRequest('POST')).key, failed.key);
});

test('after a failed load the delete dialog gives no recipe count, not "(0)"', async () => {
  render(h(App));
  const recipesLabel = () => document.querySelector('input[name="delete-recipes"]').closest('label').textContent;
  await answer(await nextRequest('GET'), json(500, { error: 'Down.' }));
  openDeleteAll();
  assert.equal(recipesLabel(), 'Recipes');
  // The recipes are still there, and are counted once they are loaded.
  fireEvent.click(button('Try again'));
  await answer(await nextRequest('GET'), listAnswer());
  assert.equal(recipesLabel(), 'Recipes (1)');
});

test('after a failed load, "Try again" waits for an import still running', async () => {
  render(h(App));
  await answer(await nextRequest('GET'), json(500, { error: 'Down.' }));
  pickBackup();
  const post = await nextRequest('POST');
  assert.equal(button('Try again').disabled, true);
  await answer(post, json(201, { importedCount: 1, recipes: [{ ...RECIPE, id: 'r2', title: 'Pie' }], etags: {} }));
  await waitFor(() => assert.equal(button('Try again').disabled, false));
});

test('delete-all waits for the list to load', async () => {
  render(h(App));
  await answer(await nextRequest('GET'), listAnswer());
  openDeleteAll();
  const confirm = () => button('Delete recipes');

  // A delete that fails part-way reloads the list; the next try waits for that load.
  fireEvent.click(confirm());
  await answer(await nextRequest('DELETE'), json(500, { error: 'Stopped part-way.' }));
  const reload = await nextRequest('GET');
  assert.equal(confirm().disabled, true);
  assert.ok(screen.getByText(/Waiting for your recipes to load/));
  await answer(reload, listAnswer());
  assert.equal(confirm().disabled, false);

  fireEvent.click(confirm());
  await answer(await nextRequest('DELETE'), json(200, { deletedCount: 1, deletedParts: ['recipes'] }));
  // A boolean, not the element: a failing assert on a happy-dom element inspects its whole graph.
  assert.equal(screen.queryByRole('dialog') === null, true);
  assert.ok(screen.getByText('No recipes found'));
  assert.deepEqual(disabled(), NONE);
});

test('Edit waits for a favorite change of that recipe, then opens on the version it saved', async () => {
  render(h(App));
  await answer(await nextRequest('GET'), listAnswer());
  fireEvent.click(button('Soup'));
  const edits = () => [button('Edit recipe').disabled, button('Edit Recipe').disabled];
  assert.deepEqual(edits(), [false, false]);

  fireEvent.click(button('Toggle favorite'));
  const put = await nextRequest('PUT');
  assert.equal(put.ifMatch, '"v1"');
  assert.deepEqual(edits(), [true, true]);
  await answer(put, json(200, { ...RECIPE, favorite: true }, { ETag: '"v2"' }));
  await waitFor(() => assert.deepEqual(edits(), [false, false]));

  fireEvent.click(button('Edit Recipe'));
  assert.ok(screen.getByRole('dialog', { name: /Edit/ }));
  fireEvent.click(button('Save Changes'));
  const save = await nextRequest('PUT');
  assert.equal(save.ifMatch, '"v2"', 'the form was filled from the version the favorite change saved');
  await answer(save, json(200, { ...RECIPE, favorite: true }, { ETag: '"v3"' }));
  await waitFor(() => assert.equal(screen.queryByRole('dialog', { name: /Edit/ }) === null, true));
});
