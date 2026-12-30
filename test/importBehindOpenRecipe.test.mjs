// An import that brings in another device's edit of the recipe whose window or form is open, in the real
// App against a scripted service that checks versions as the API does: an edit saved after that must
// not overwrite the other device's change.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { backupText } from '../src/utils/backupPhotos.ts';

const OTHERS = 'Written on the other device';
const PHOTO = '0123456789abcdef';
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 1]);
const SOUP = { ...INITIAL_RECIPES[0], id: 'soup', title: 'Soup', description: 'Old' };
const PIE = { ...INITIAL_RECIPES[1], id: 'pie', title: 'Pie' };

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const originalFetch = globalThis.fetch;
const originalError = console.error;
let undo;
let server;

/** The recipe service: every write gives a recipe a new version, and an old If-Match is refused. */
function service(...listed) {
  const stored = new Map();
  const answered = new Map();
  let versions = 0;
  const store = (recipe) => {
    stored.set(recipe.id, { recipe, etag: `"v${(versions += 1)}"` });
    return stored.get(recipe.id);
  };
  listed.forEach(store);
  const state = { stored, down: () => false, held: null, imports: 0 };
  /** What another device saves. */
  state.editElsewhere = (id) => store({ ...stored.get(id).recipe, description: OTHERS });
  /** Holds the answer to the next import until the function it returns is called. */
  state.holdImport = () => {
    let release;
    state.held = new Promise((resolve) => (release = resolve));
    return release;
  };
  const manyOf = (ids) => {
    const found = ids.map((id) => stored.get(id));
    return {
      recipes: found.map(({ recipe }) => recipe),
      etags: Object.fromEntries(found.map(({ recipe, etag }) => [recipe.id, etag])),
    };
  };
  const importAll = async (init) => {
    state.imports += 1;
    await state.held;
    const { recipes } = JSON.parse(init.body);
    if (state.down(recipes)) return json(503, { error: 'Down.' });
    // A repeated key is answered with the recipes as they are now.
    const key = new Headers(init.headers).get('Idempotency-Key');
    if (!answered.has(key)) {
      const ids = recipes.map((r) => store({ ...PIE, ...r, id: `id-${r.title}` }).recipe.id);
      answered.set(key, ids);
    }
    return json(201, manyOf(answered.get(key)));
  };
  state.fetchRecipes = async (url, init) => {
    const method = init.method ?? 'GET';
    if (method === 'POST') return await importAll(init);
    if (method === 'GET') {
      return json(200, { storage: 'cosmos', ...manyOf([...stored.keys()]), continuationToken: null });
    }
    const current = stored.get(decodeURIComponent(String(url).split('/').at(-1)));
    const ifMatch = new Headers(init.headers).get('If-Match');
    if (ifMatch && ifMatch !== current.etag) return json(412, { error: 'Changed.' }, { ETag: current.etag });
    const { recipe, etag } = store({ ...current.recipe, ...JSON.parse(init.body) });
    return json(200, recipe, { ETag: etag });
  };
  state.fetchPhotos = async (url, init) => {
    if (init.method !== 'PUT') return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', ETag: `"${PHOTO}"` } });
    const id = /recipes\/([^/]+)\/photo$/.exec(String(url))[1];
    const { recipe, etag } = store({ ...stored.get(id).recipe, photo: PHOTO });
    return json(200, recipe, { ETag: etag });
  };
  return state;
}

beforeEach(() => {
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = async () => json(200, { storage: 'cosmos' }); // The start-up health check.
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  const deps = (name) => ({
    getToken: async () => null,
    retry: { fetch: (url, init) => server[name](url, init), sleep: async () => undefined, random: () => 0 },
  });
  undo = [replaceApiDependenciesForTests(deps('fetchRecipes')), replacePhotoDependenciesForTests(deps('fetchPhotos'))];
});
afterEach(() => {
  cleanup();
  for (const restore of undo) restore();
  globalThis.fetch = originalFetch;
  console.error = originalError;
  sessionStorage.clear();
});

const button = (name) => screen.getByRole('button', { name });
const press = (name) => act(async () => void fireEvent.click(button(name)));
const toast = () => document.querySelector('.toast').textContent;
const fileInput = () => document.querySelector('input[name="importFile"]');
const pick = (text) =>
  act(async () => {
    const file = new File([text], 'backup.json', { type: 'application/json' });
    fireEvent.change(fileInput(), { target: { files: [file] } });
  });
const importEnds = () => waitFor(() => assert.equal(fileInput().disabled, false));
const titleField = () => document.querySelector('input[name="title"]');
const typeTitle = (value) => act(async () => void fireEvent.change(titleField(), { target: { value } }));

/**
 * Soup is listed without a picture, and another device has edited it since. An import that has its picture
 * is waiting for the service to save the new pie, and the user can still open recipes.
 */
async function importWithSoupsPicture() {
  server = service(SOUP);
  render(h(App));
  await screen.findByRole('button', { name: 'Soup' });
  server.editElsewhere('soup');
  const release = server.holdImport();
  await pick(backupText([SOUP, PIE], new Map([[0, Buffer.from(JPEG).toString('base64')]])));
  await screen.findByRole('dialog', { name: 'Already in your list' });
  await press('Import 1 new recipe');
  await waitFor(() => assert.equal(server.imports, 1));
  return async () => {
    await act(async () => release());
    await importEnds();
    assert.equal(server.stored.get('soup').recipe.photo, PHOTO, 'the picture is in');
  };
}

test('an edit from a window that was open while its picture came in keeps the other device\'s change', async () => {
  const finishImport = await importWithSoupsPicture();
  await press('Soup');
  await finishImport();
  const shown = screen.getByRole('dialog', { name: /Soup/ }).textContent;

  await press('Edit Recipe');
  await typeTitle('Onion soup');
  await press('Save Changes');
  await waitFor(() => assert.equal(server.stored.get('soup').recipe.title, 'Onion soup'));
  assert.equal(server.stored.get('soup').recipe.description, OTHERS);
  assert.ok(shown.includes(OTHERS), 'the window showed it before the edit');
});

test('a form that was open meanwhile keeps its text, and its save finds the conflict', async () => {
  const finishImport = await importWithSoupsPicture();
  await press('Soup');
  await press('Edit Recipe');
  await typeTitle('Onion soup');
  await finishImport();
  assert.equal(titleField().value, 'Onion soup');

  await press('Save Changes');
  await waitFor(() => assert.ok(document.getElementById('save-conflict-title') !== null, 'the user is asked'));
  const { title, description } = server.stored.get('soup').recipe;
  assert.deepEqual([title, description], ['Soup', OTHERS]);
  assert.equal(titleField().value, 'Onion soup');
});

test('an edit from a window that was open while a repeated import answered keeps the other device\'s change', async () => {
  server = service();
  render(h(App));
  await waitFor(() => assert.ok(fileInput() && !fileInput().disabled));
  // Two requests, of which the second fails: importing the file again repeats the first.
  const file = JSON.stringify(Array.from({ length: 101 }, (_, i) => ({ ...PIE, title: `N${i}` })));
  server.down = (recipes) => recipes.length === 1;
  await pick(file);
  await waitFor(() => assert.match(toast(), /^Imported 100 of 101 recipes/));
  await importEnds();

  server.down = () => false;
  server.editElsewhere('id-N0');
  const release = server.holdImport();
  await pick(file);
  await press('N0');
  await act(async () => release());
  await importEnds();
  assert.equal(server.stored.size, 101, 'the first 100 were not saved again');

  await press('Edit Recipe');
  await typeTitle('Mine');
  await press('Save Changes');
  await waitFor(() => assert.equal(server.stored.get('id-N0').recipe.title, 'Mine'));
  assert.equal(server.stored.get('id-N0').recipe.description, OTHERS);
});
