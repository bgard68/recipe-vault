// What the demo holds of a deleted recipe, to undo the delete, is gone from memory once the session has ended,
// and not only refused to the next person. In the real App: how the session ends is App's to notice.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { startDemo } from '../src/api/authDemo.ts';
import { forgetPublicRecipesForTests } from '../src/api/publicRecipesStore.ts';
import { deleteRecipe, loadRecipes, restoreDeletedRecipe } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { fakeMsal } from './support/fakeMsal.mjs';
import { installFakeCaches } from './support/photos.mjs';

// Only how long a failure takes: a busy computer must not make one.
configure({ asyncUtilTimeout: 20_000 });

const MODE = 'browser-local';
const realFetch = globalThis.fetch;
const realError = console.error;
let caches;
let restoreMsal;

beforeEach(() => {
  caches = installFakeCaches();
  console.error = () => undefined; // That the public list cannot be read here is logged by design.
  globalThis.fetch = async () => new Response('{}', { status: 404 });
  forgetPublicRecipesForTests();
  restoreMsal = replaceMsalClientForTests(fakeMsal({}).create);
  window.history.replaceState(null, '', '/?demo');
  startDemo();
});
afterEach(() => {
  cleanup();
  restoreMsal();
  caches.remove();
  window.history.replaceState(null, '', '/');
  globalThis.fetch = realFetch;
  console.error = realError;
  localStorage.clear();
  sessionStorage.clear();
});

test('leaving the demo forgets the recipe that was deleted last', async () => {
  render(h(App));
  const leave = await screen.findByRole('button', { name: 'Leave demo' });
  const { recipes } = await loadRecipes(MODE);
  const deleted = await deleteRecipe(recipes[0].id, MODE);
  fireEvent.click(leave);
  await screen.findByRole('button', { name: 'Try the demo' });
  // While it was still held, this said that the session had changed.
  await assert.rejects(restoreDeletedRecipe(deleted, MODE), { status: 404 });
});
