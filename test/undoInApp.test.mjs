// Delete, Undo and Recently deleted in the real App, over a fake MSAL client and a scripted API that keeps
// deleted recipes, and in the demo, which keeps only the last one and sends nothing.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { RestoreRefusedError } from '../src/api/deletedRecipesApi.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { putPhoto } from '../src/api/photosApi.ts';
import { forgetPublicRecipesForTests } from '../src/api/publicRecipesStore.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { dayOf } from '../src/utils/calendarDays.ts';
import { UNDO_MS, undoOffer } from '../src/utils/undoOffer.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';
import { installFakeCaches, jpegOf } from './support/photos.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const ID = `deleted-${'a'.repeat(64)}`;
const ACCOUNT_LINE = 'You can put it back for 30 days. Links you shared to it stop working.';
const DEMO_LINE = 'You can undo this right after.';

const recipe = (id, title, extra = {}) => ({
  id,
  userId: 'owner',
  title,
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
  ...extra,
});
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
let restores;
let msal;
let recipes;
/** The deleted recipe the API keeps. */
let kept;
let requests;
/** Set to hold or replace an answer: (line) => Response | Promise | undefined. */
let intercept;

async function api(url, init = {}) {
  const { pathname } = new URL(url, 'http://localhost');
  const line = `${init.method ?? 'GET'} ${pathname}`;
  requests.push(line);
  const special = await intercept(line);
  if (special) return special;
  if (pathname === '/api/meal-plan') {
    const entries = [{ id: 'e1', date: dayOf(new Date()), recipeId: 'r1', title: 'Soup', servings: 2 }];
    return json(200, { entries }, { ETag: '"p1"' });
  }
  if (pathname === '/api/shopping-list') return json(200, { items: [] }, { ETag: '"l1"' });
  if (line === `POST /api/deleted-recipes/${ID}/restore`) {
    if (!kept) return json(404, { error: 'Not found.' });
    recipes = [kept, ...recipes.filter(({ id }) => id !== kept.id)];
    return json(200, { recipe: kept, newId: false }, { ETag: '"back"' });
  }
  if (line === 'GET /api/deleted-recipes') {
    const { id, title } = kept;
    const entry = { deletedId: ID, recipeId: id, title, deletedAt: new Date().toISOString(), daysLeft: 30 };
    return json(200, { recipes: [entry], full: false });
  }
  if (line === 'DELETE /api/me/data') {
    recipes = [];
    return json(200, { deletedCount: 1, deletedParts: ['recipes'] });
  }
  if (line.startsWith('DELETE /api/recipes/')) {
    const id = pathname.split('/').pop();
    kept = recipes.find((one) => one.id === id);
    recipes = recipes.filter((one) => one.id !== id);
    return json(200, { deleted: true, id, deletedId: ID });
  }
  return json(200, { storage: 'cosmos', recipes, etags: {}, continuationToken: null });
}

beforeEach(() => {
  recipes = [recipe('r1', 'Soup'), recipe('r2', 'Bread')];
  kept = undefined;
  requests = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = async (url, init) =>
    String(url).endsWith('/api/health') ? json(200, { storage: 'cosmos' }) : api(url, init);
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: () => undefined,
  });
  const deps = { getToken: getApiBearerToken, retry: { fetch: api, sleep: async () => undefined, random: () => 0 } };
  restores = [
    replaceMsalClientForTests(msal.create),
    replaceApiDependenciesForTests(deps),
    replaceKitchenDependenciesForTests(deps),
  ];
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** Not assert.equal(element, null): a failure would print the whole page, which takes minutes. */
const absent = (element) => assert.ok(element === null, 'it is still on the page');
const describe = (element) =>
  `<${element.localName} class="${element.className}" disabled=${element.disabled}> in ${element.closest('[role="dialog"]') ? 'a window' : 'the page'}`;
const focusIsOn = (element) =>
  assert.ok(document.activeElement === element, `the focus is on ${describe(document.activeElement)}, not on ${describe(element)}`);
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const barText = () => document.querySelector('.action-bar-text')?.textContent;
const barIs = (text) => waitFor(() => assert.equal(barText(), text));
const toast = () => document.querySelector('.toast').textContent;
const toastIs = (text) => waitFor(() => assert.equal(toast(), text));
const card = (title) => screen.queryByRole('button', { name: title });
const openView = (name) => fireEvent.click(within(document.querySelector('nav[aria-label="Views"]')).getByText(name));
const question = () => screen.getByRole('group', { name: /^Delete “/ });
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
/** An answer to give from outside. */
function held() {
  let give;
  const answer = new Promise((resolve) => (give = resolve));
  return { answer, give: (response) => act(async () => give(response)) };
}

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: recipes[0].title });
}
async function start() {
  render(h(App));
  await signInAs(ALICE);
}
async function remove(title, line) {
  click(title);
  click('Delete Recipe');
  const warning = document.getElementById(question().getAttribute('aria-describedby'));
  assert.equal(warning.textContent, line);
  click('Confirm Delete');
  await barIs(`“${title}” deleted`);
}

test('a deleted recipe can be undone at once: one Tab from where the focus is, and it is back in the list', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  assert.equal(toast(), 'Recipe deleted');
  assert.match(document.querySelector('.toast').className, /behind-bar/, 'read out, and the bar is what is seen');
  absent(card('Soup'));
  const main = document.querySelector('main');
  await waitFor(() => assert.ok(document.activeElement === main));
  assert.ok(main.querySelector('button') === button('Undo'), 'the first stop in the main area');
  button('Undo').focus();
  click('Undo');
  await toastIs('“Soup” is back.');
  assert.ok(card('Soup'));
  await barIs(undefined);
  await waitFor(() => assert.ok(document.activeElement === main));
});

test('the meal plan entry of a deleted recipe works again after Undo, and the bar stays when the view changes', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  openView('Meal plan');
  const inPlan = () => within(document.querySelector('main')).queryByRole('button', { name: 'Soup' });
  await screen.findAllByText('Soup');
  await settle();
  absent(inPlan());
  assert.equal(barText(), '“Soup” deleted');
  click('Undo');
  await waitFor(() => assert.ok(inPlan()));
});

test('a refresh that began before Undo does not take the recipe off the screen again', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  const read = held();
  const before = [...recipes];
  intercept = (line) => (line === 'GET /api/recipes' ? read.answer : undefined);
  click('Refresh recipes');
  click('Undo');
  await toastIs('“Soup” is back.');
  await read.give(json(200, { storage: 'cosmos', recipes: before, etags: {}, continuationToken: null }));
  await settle();
  assert.ok(card('Soup'));
});

test('a limit that stands in the way is said in the bar, and Undo can be tried again', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  intercept = (line) =>
    line.endsWith('/restore') ? json(422, { error: 'Too many.', code: 'recipes' }) : undefined;
  click('Undo');
  await barIs('“Soup” is still deleted. You have 1,000 recipes, the most there can be. Delete one first.');
  assert.equal(screen.getByRole('alert').textContent, barText());
  assert.ok(button('Close'));
  intercept = () => undefined;
  click('Try again');
  await toastIs('“Soup” is back.');
});

test('when nobody knows whether it worked, the bar does not say that the recipe is still deleted', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  intercept = (line) => (line.endsWith('/restore') ? json(503, { error: 'Busy.' }) : undefined);
  click('Undo');
  await waitFor(() => assert.match(barText(), /^We do not know if it worked\./));
  assert.doesNotMatch(barText(), /still deleted/);
  assert.ok(button('Try again'));
});

test('a recipe put back on another device meanwhile is said and looked for', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  recipes = [kept, ...recipes];
  kept = undefined;
  click('Undo');
  await toastIs('“Soup” was already put back, or is gone.');
  await waitFor(() => assert.ok(card('Soup')));
  await barIs(undefined);
});

test('a delete whose answer names nothing to undo has no bar', async () => {
  await start();
  intercept = (line) => (line === 'DELETE /api/recipes/r1' ? json(200, { deleted: true, id: 'r1' }) : undefined);
  click('Soup');
  click('Delete Recipe');
  click('Confirm Delete');
  await toastIs('Recipe deleted');
  assert.equal(barText(), undefined);
  assert.doesNotMatch(document.querySelector('.toast').className, /behind-bar/);
});

test('a second delete whose answer names nothing to undo takes the bar of the first one away', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  intercept = (line) => (line === 'DELETE /api/recipes/r2' ? json(200, { deleted: true, id: 'r2' }) : undefined);
  click('Bread');
  click('Delete Recipe');
  click('Confirm Delete');
  await waitFor(() => absent(card('Bread')));
  assert.equal(barText(), undefined);
  assert.equal(toast(), 'Recipe deleted');
  assert.doesNotMatch(document.querySelector('.toast').className, /behind-bar/, 'it is the only thing that says so');
});

test('Delete My Data waits for an Undo that runs, and then removes what it brought back and the bar', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  const restoring = held();
  intercept = (line) => (line.endsWith('/restore') ? restoring.answer : undefined);
  click('Undo');
  click('Account');
  fireEvent.click(await screen.findByRole('button', { name: /^Delete My Data/ }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Recipes/ }));
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'DELETE' } });
  const confirm = () => dialog.querySelector('button[type="submit"]');
  assert.equal(confirm().disabled, true, 'while the restore is under way');
  const back = kept;
  await restoring.give(json(200, { recipe: back, newId: false }, { ETag: '"back"' }));
  intercept = () => undefined;
  await waitFor(() => assert.equal(confirm().disabled, false));
  fireEvent.click(confirm());
  await waitFor(() => absent(screen.queryByRole('dialog')));
  assert.equal(barText(), undefined);
  absent(card('Soup'));
});

test('Delete My Data takes away a bar that could still be used', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  click('Account');
  fireEvent.click(await screen.findByRole('button', { name: /^Delete My Data/ }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Recipes/ }));
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'DELETE' } });
  assert.equal(barText(), '“Soup” deleted');
  fireEvent.click(dialog.querySelector('button[type="submit"]'));
  await waitFor(() => assert.equal(barText(), undefined));
});

test('signing out takes the bar and the window away, and a late answer does not reach the next person', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  const restoring = held();
  intercept = (line) => (line.endsWith('/restore') ? restoring.answer : undefined);
  const late = kept;
  click('Undo');
  click('Recently deleted');
  assert.ok(screen.getByRole('dialog', { name: 'Recently deleted' }));
  click('Sign out');
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ });
  recipes = [recipe('b1', 'Pie')];
  await signInAs(BOB);
  assert.equal(barText(), undefined);
  absent(screen.queryByRole('dialog'));
  await restoring.give(json(200, { recipe: late, newId: false }));
  await settle();
  absent(card('Soup'));
  assert.doesNotMatch(toast(), /Soup/);
});

test('Recently deleted opens from beside Refresh, and a recipe restored there is back in the list', async () => {
  await start();
  await remove('Soup', ACCOUNT_LINE);
  button('Recently deleted').focus(); // As a real click does.
  click('Recently deleted');
  const dialog = screen.getByRole('dialog', { name: 'Recently deleted' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Restore Soup' }));
  await waitFor(() => assert.match(dialog.textContent, /“Soup” is back in your recipes\./));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  assert.ok(card('Soup'));
  focusIsOn(button('Recently deleted'));
});

test('on a phone it is in the More menu, after Import', async () => {
  await start();
  click('More');
  const names = screen.getAllByRole('menuitem').map((item) => item.textContent);
  assert.equal(names[names.indexOf('Import recipes') + 1], 'Recently deleted');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Recently deleted' }));
  assert.ok(screen.getByRole('dialog', { name: 'Recently deleted' }));
});

test('the button is there when the list failed to load, and waits while it loads', async () => {
  const load = held();
  intercept = (line) => (line === 'GET /api/recipes' ? load.answer : undefined);
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(ALICE) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await waitFor(() => assert.equal(button('Recently deleted').disabled, true));
  await load.give(json(400, { error: 'No list today.' }));
  await waitFor(() => assert.equal(button('Recently deleted').disabled, false));
});

test('the demo offers only Undo, without a time limit, and sends nothing', async () => {
  const fake = installFakeCaches();
  forgetPublicRecipesForTests();
  try {
    window.history.replaceState(null, '', '/?demo');
    render(h(App));
    const [{ id, title }] = DEMO_RECIPES;
    await screen.findByRole('button', { name: title });
    absent(screen.queryByRole('button', { name: 'Recently deleted' }));
    click('More');
    absent(screen.queryByRole('menuitem', { name: 'Recently deleted' }));
    click('More');
    requests = [];
    await remove(title, DEMO_LINE);
    assert.ok(button('Close'), 'it stays until it is used or closed');
    click('Undo');
    await toastIs(`“${title}” is back.`);
    assert.ok(card(title));
    assert.deepEqual(requests, []);
    assert.ok(id);
  } finally {
    fake.remove();
  }
});

test('the demo says when the photo of a recipe could not be brought back', async () => {
  const fake = installFakeCaches();
  forgetPublicRecipesForTests();
  try {
    window.history.replaceState(null, '', '/?demo');
    const first = render(h(App));
    const [{ id, title }] = DEMO_RECIPES;
    await screen.findByRole('button', { name: title });
    await act(() => putPhoto(id, jpegOf(3)));
    first.unmount();
    render(h(App));
    await screen.findByRole('button', { name: title });
    await settle();
    fake.remove();
    await remove(title, DEMO_LINE);
    click('Undo');
    await toastIs(`“${title}” is back, without its photo.`);
  } finally {
    fake.remove();
  }
});

test('a failed Undo cuts a long title shorter, because the reason comes after it', async () => {
  const options = {
    canOnlyUndo: false,
    hadPhoto: false,
    restore: async () => Promise.reject(new RestoreRefusedError('Full.', 'storage')),
    refreshRecipes: () => undefined,
    notify: () => undefined,
  };
  const failed = await undoOffer({ deletedId: ID, recipeId: 'r1', title: 'x'.repeat(200) }, options).run();
  assert.equal(failed.text, `“${'x'.repeat(30)}…” is still deleted. There is no room for it. Delete a few recipes first.`);
});

test('what Undo says: the recipe beside another one, a long title cut, and the time', async () => {
  const said = [];
  const long = 'x'.repeat(200);
  const options = {
    canOnlyUndo: false,
    hadPhoto: true,
    restore: async () => ({ recipe: recipe('n1', long), etag: null, newId: true }),
    refreshRecipes: () => undefined,
    notify: (text) => said.push(text),
  };
  const offer = undoOffer({ deletedId: ID, recipeId: 'r1', title: long }, options);
  assert.equal(offer.lasts, UNDO_MS);
  assert.equal(UNDO_MS, 10_000);
  assert.equal(await offer.run(), null);
  assert.deepEqual(said, [`“${'x'.repeat(60)}…” is back, beside the one you already have, without its photo.`]);
});
