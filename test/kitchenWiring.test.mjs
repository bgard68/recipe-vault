// The meal plan, the shopping list and sharing in the real App, over a fake MSAL client and a
// scripted API that stores both documents: the recipe window's actions, the messages, a list that
// loads late or not at all, and the end of a session with something open or unsaved.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { useKitchen } from '../src/hooks/useKitchen.ts';
import { useSignOutWhenSaved } from '../src/hooks/useSignOutWhenSaved.ts';
import { addDays, dayOf } from '../src/utils/calendarDays.ts';
import { addedMessage, droppedMessage, hasIngredients, unsavedMessage } from '../src/utils/kitchenMessages.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');

const ingredients = (count) =>
  Array.from({ length: count }, (_, i) => ({ id: `i${i}`, amount: '1', unit: 'cup', item: `food ${'abcdefghij'[i]}` }));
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
  ingredients: ingredients(3),
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});
const item = (id, name) => ({ id, amount: '1', unit: '', item: name, checked: false, sources: [] });

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
let restores;
let msal;
let recipes;
/** What the API stores, by path. */
let stored;
let requests;
/** Set to hold or replace an answer: (method, path, init, url) => Response | Promise | undefined. */
let intercept;

async function api(url, init) {
  const { pathname } = new URL(url, 'http://localhost');
  const method = init.method ?? 'GET';
  requests.push(`${method} ${pathname}`);
  const special = await intercept(method, pathname, init, url);
  if (special) return special;
  const doc = stored[pathname];
  if (doc) {
    if (method === 'PUT') {
      if (new Headers(init.headers).get('If-Match') !== doc.etag) return json(412, { error: 'Changed' }, { ETag: doc.etag });
      doc.body = JSON.parse(init.body);
      doc.etag = `"v${++doc.version}"`;
    }
    return json(200, doc.body, { ETag: doc.etag });
  }
  if (pathname.endsWith('/share')) return json(200, { shared: false });
  if (method === 'POST') {
    const created = recipe(`new-${recipes.length}`, JSON.parse(init.body).title);
    recipes.push(created);
    return json(201, created, { ETag: '"v1"' });
  }
  return json(200, { storage: 'cosmos', recipes, etags: {}, continuationToken: null });
}

beforeEach(() => {
  recipes = [recipe('r1', 'Soup'), recipe('r2', 'Bread', { servings: 1, ingredients: ingredients(1) })];
  stored = {
    '/api/meal-plan': { body: { entries: [] }, etag: '"none"', version: 0 },
    '/api/shopping-list': { body: { items: [] }, etag: '"none"', version: 0 },
  };
  requests = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = async (url, init) =>
    String(url).endsWith('/api/health') ? json(200, { storage: 'cosmos' }) : api(url, init ?? {});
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

const EXPIRED =
  'Your session expired. Please sign in again. On a shared computer, your Microsoft account may still be signed in.';
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const toast = () => document.querySelector('.toast')?.textContent;
const toastIs = (text) => waitFor(() => assert.equal(toast(), text));
const openView = (name) => fireEvent.click(within(document.querySelector('nav[aria-label="Views"]')).getByText(name));
const dialogs = () =>
  [...document.querySelectorAll('[role="dialog"]')].map((d) =>
    document.getElementById(d.getAttribute('aria-labelledby')).textContent.trim()
  );
const currentView = () => document.querySelector('nav[aria-label="Views"] [aria-current="page"]').textContent;
const sent = (method, path) => requests.filter((r) => r === `${method} ${path}`).length;
const listItems = () => stored['/api/shopping-list'].body.items;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: recipes[0].title });
}
async function start() {
  render(h(App));
  await signInAs(ALICE);
}

/** Holds every answer to `method path` until the returned function is called. */
function hold(method, path) {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (m, p) => (m === method && p === path ? gate.then(() => undefined) : undefined);
  return () => act(async () => release());
}

/** A plan entry for today, which is in the week the planner opens on. */
const planned = (id, recipeId, title, servings) => ({ id, date: dayOf(new Date()), recipeId, title, servings });
function storePlan(...entries) {
  stored['/api/meal-plan'] = { body: { entries }, etag: '"v1"', version: 1 };
}

test('a recipe is added to the shopping list for the servings chosen in its window', async () => {
  await start();
  assert.equal(sent('GET', '/api/shopping-list'), 0, 'nothing is loaded before it is needed');
  click('Soup');
  for (let i = 0; i < 4; i++) click('Increase servings');
  click('Add to shopping list');
  await toastIs('Added 3 ingredients for 6 servings to your shopping list.');
  assert.deepEqual(dialogs(), ['Soup'], 'the recipe stays open');
  openView('Shopping list');
  openView('Recipes'); // Leaving the view saves at once.
  await waitFor(() => assert.deepEqual(listItems().map((i) => i.amount), ['3', '3', '3']));
  assert.equal(sent('GET', '/api/meal-plan'), 0);
});

test('one ingredient for one serving is said in the singular', async () => {
  await start();
  click('Bread');
  click('Add to shopping list');
  await toastIs('Added 1 ingredient for 1 serving to your shopping list.');
});

test('a recipe without ingredients says so and loads nothing', async () => {
  recipes[0] = recipe('r1', 'Soup', { ingredients: [] });
  await start();
  click('Soup');
  click('Add to shopping list');
  await toastIs('This recipe has no ingredients to add.');
  assert.equal(sent('GET', '/api/shopping-list'), 0);
});

test('an addition made before the list has loaded waits for it and keeps what is stored', async () => {
  stored['/api/shopping-list'] = { body: { items: [item('old', 'milk')] }, etag: '"v7"', version: 7 };
  await start();
  const release = hold('GET', '/api/shopping-list');
  click('Soup');
  click('Add to shopping list');
  await waitFor(() => assert.equal(button('Add to shopping list').disabled, true));
  assert.equal(toast().includes('Added'), false, 'not told before it is known');
  assert.equal(sent('PUT', '/api/shopping-list'), 0);
  await release();
  await toastIs('Added 3 ingredients for 2 servings to your shopping list.');
  assert.equal(button('Add to shopping list').disabled, false);
  await waitFor(() => assert.equal(listItems().length, 4), { timeout: 3000 });
  assert.equal(listItems()[0].item, 'milk');
});

test('what does not fit on the stored list is counted, also when the list loads after the click', async () => {
  const full = (n) => Array.from({ length: n }, (_, i) => item(`x${i}`, `thing ${i}`));
  stored['/api/shopping-list'] = { body: { items: full(299) }, etag: '"v1"', version: 1 };
  await start();
  click('Soup');
  click('Add to shopping list');
  await toastIs(
    'Added 1 ingredient for 2 servings to your shopping list. 2 were left out because the list is full. Clear the done items or delete some to make room.'
  );
  click('Add to shopping list');
  await toastIs('Nothing was added. Your shopping list is full. Clear the done items or delete some to make room.');
});

/** Every text the toast shows from now on. */
function watchToast() {
  const told = [];
  const observer = new MutationObserver(() => told.push(toast()));
  observer.observe(document.querySelector('.toast'), { childList: true, characterData: true, subtree: true });
  return told;
}
const fullList = () => Array.from({ length: 300 }, (_, i) => item(`x${i}`, `thing ${i}`));

for (const [when, already] of [
  ['the list was loaded', true],
  ['the list loads after the click', false],
]) {
  test(`a full list is told in one message when ${when}`, async () => {
    stored['/api/shopping-list'] = { body: { items: fullList() }, etag: '"v1"', version: 1 };
    await start();
    if (already) {
      openView('Shopping list');
      await screen.findByText('thing 0');
      openView('Recipes');
    }
    click('Soup');
    const told = watchToast();
    click('Add to shopping list');
    await toastIs('Nothing was added. Your shopping list is full. Clear the done items or delete some to make room.');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 1200))); // Past the save.
    assert.deepEqual(told, ['Nothing was added. Your shopping list is full. Clear the done items or delete some to make room.']);
  });
}

test('an addition that another device leaves no room for is told once', async () => {
  await start();
  click('Soup');
  click('Add to shopping list');
  await toastIs('Added 3 ingredients for 2 servings to your shopping list.');
  stored['/api/shopping-list'] = { body: { items: fullList() }, etag: '"v9"', version: 9 };
  const told = watchToast();
  await waitFor(() => assert.match(toast(), /is full/), { timeout: 3000 });
  await settle();
  assert.deepEqual(told, [
    'The shopping list is full, so 3 items were not added: food a, food b and food c.',
  ]);
});

test('a list that could not be loaded is told once, and pressing again adds the recipe once', async () => {
  await start();
  intercept = (method, path) => (path === '/api/shopping-list' ? json(400, { error: 'Down.' }) : undefined);
  click('Soup');
  click('Add to shopping list');
  await toastIs('Your shopping list could not be loaded. Open Shopping list to try again.');
  assert.equal(button('Add to shopping list').disabled, false);
  intercept = () => undefined;
  click('Add to shopping list');
  await toastIs('Added 3 ingredients for 2 servings to your shopping list.');
  await waitFor(() => assert.equal(listItems().length, 3), { timeout: 3000 });
});

const NOT_LOADED = 'Your shopping list could not be loaded. Open Shopping list to try again.';
const failPath = (failing) => {
  intercept = (method, path) => (path === failing ? json(400, { error: 'Down.' }) : undefined);
};
const amounts = () => listItems().map((i) => i.amount);

test('pressed again with other servings after a failed load, the recipe is added for those', async () => {
  await start();
  failPath('/api/shopping-list');
  click('Soup');
  click('Add to shopping list');
  await toastIs(NOT_LOADED);
  for (let i = 0; i < 4; i++) click('Increase servings');
  intercept = () => undefined;
  click('Add to shopping list');
  await toastIs('Added 3 ingredients for 6 servings to your shopping list.');
  await waitFor(() => assert.deepEqual(amounts(), ['3', '3', '3']), { timeout: 3000 });
});

test('a second week with the same recipe is added too when the list failed to load for the first', async () => {
  const today = planned('m1', 'r1', 'Soup', 4);
  storePlan(today, { ...planned('m2', 'r1', 'Soup', 2), date: addDays(today.date, 7) });
  await start();
  failPath('/api/shopping-list');
  openView('Meal plan');
  fireEvent.click(await screen.findByRole('button', { name: 'Add this week to the shopping list' }));
  click('Add');
  await toastIs(NOT_LOADED);
  intercept = () => undefined;
  click(/^Next/);
  click('Add this week to the shopping list');
  click('Add');
  await toastIs('Added 6 ingredients for 6 servings to your shopping list.');
  await waitFor(() => assert.deepEqual(amounts().sort(), ['1', '1', '1', '2', '2', '2']), { timeout: 3000 });
});

test('a load that fails again for another recipe is told again', async () => {
  recipes.push(recipe('r3', 'Water', { ingredients: [] }));
  await start();
  failPath('/api/shopping-list');
  click('Soup');
  click('Add to shopping list');
  await toastIs(NOT_LOADED);
  click('Close');
  // Another message in between, so that the second telling can be seen.
  click('Water');
  click('Add to shopping list');
  await toastIs('This recipe has no ingredients to add.');
  click('Close');
  click('Bread');
  click('Add to shopping list');
  await toastIs(NOT_LOADED);
  intercept = () => undefined;
  click('Add to shopping list');
  await toastIs('Added 4 ingredients from 2 recipes to your shopping list.');
});

test('a recipe without servings is added with its own amounts', async () => {
  recipes[0] = recipe('r1', 'Soup', { servings: 0 });
  await start();
  click('Soup');
  click('Add to shopping list');
  await toastIs('Added 3 ingredients to your shopping list.');
  await waitFor(() => assert.deepEqual(amounts(), ['1', '1', '1']), { timeout: 3000 });
});

test('an addition kept from a failed load is made when the list view loads it', async () => {
  await start();
  intercept = (method, path) => (path === '/api/shopping-list' ? json(400, { error: 'Down.' }) : undefined);
  click('Soup');
  click('Add to shopping list');
  await toastIs('Your shopping list could not be loaded. Open Shopping list to try again.');
  click('Close');
  intercept = () => undefined;
  openView('Shopping list');
  await toastIs('Added 3 ingredients for 2 servings to your shopping list.');
});

test('a save that fails is told when its view is not open', async () => {
  await start();
  intercept = (method, path) =>
    method === 'PUT' && path === '/api/shopping-list' ? json(400, { error: 'Refused.' }) : undefined;
  click('Soup');
  click('Add to shopping list');
  await waitFor(() => assert.match(toast(), /^Your last changes to the shopping list are not saved\./), { timeout: 3000 });
});

test('with its view open, a problem is shown there and not in a toast', async () => {
  await start();
  intercept = (method, path) => (path === '/api/shopping-list' ? json(400, { error: 'Down.' }) : undefined);
  openView('Shopping list');
  await waitFor(() => assert.match(screen.getByRole('alert').textContent, /Could not load the shopping list/));
  assert.doesNotMatch(toast(), /load/);
});

test('a recipe is planned for the chosen servings, over its window, which stays open', async () => {
  await start();
  click('Soup');
  click('Increase servings');
  click('Plan this recipe');
  assert.equal(dialogs().length, 2);
  const dialog = document.querySelectorAll('[role="dialog"]')[1];
  await waitFor(() => assert.equal(dialog.querySelector('button[type="submit"]').disabled, false));
  fireEvent.click(dialog.querySelector('button[type="submit"]'));
  await waitFor(() => assert.deepEqual(dialogs(), ['Soup']));
  assert.match(toast(), /^Planned for \w+, \w+ \d+, for 3 servings\.$/);
  await waitFor(() => assert.equal(stored['/api/meal-plan'].body.entries.length, 1));
  const [entry] = stored['/api/meal-plan'].body.entries;
  assert.deepEqual([entry.recipeId, entry.servings], ['r1', 3]);
  assert.equal(sent('GET', '/api/shopping-list'), 0);
});

/** Opens "Plan this recipe" over the recipe window and waits until it can be submitted. */
async function openPlanDialog() {
  click('Plan this recipe');
  const dialog = document.querySelectorAll('[role="dialog"]')[1];
  await waitFor(() => assert.equal(dialog.querySelector('button[type="submit"]').disabled, false));
  return dialog;
}
const PLAN_NOT_SAVED = /^Your last changes to the meal plan are not saved\./;

for (const reopened of [false, true]) {
  test(`a plan save that fails is told${reopened ? ', also with the plan dialog open again' : ''}`, async () => {
    await start();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    intercept = (method) => (method === 'PUT' ? gate.then(() => json(400, { error: 'Refused.' })) : undefined);
    click('Soup');
    fireEvent.click((await openPlanDialog()).querySelector('button[type="submit"]'));
    await waitFor(() => assert.equal(sent('PUT', '/api/meal-plan'), 1), { timeout: 3000 });
    if (reopened) await openPlanDialog();
    await act(async () => release());
    await waitFor(() => assert.match(toast(), PLAN_NOT_SAVED));
  });
}

test('a plan that could not be loaded is told in the plan dialog, and not in a toast', async () => {
  await start();
  failPath('/api/meal-plan');
  click('Soup');
  click('Plan this recipe');
  await waitFor(() => assert.match(screen.getByRole('alert').textContent, /Could not load the meal plan/));
  assert.doesNotMatch(toast(), /load/);
});

for (const name of ['Plan this recipe', 'Share recipe']) {
  test(`"${name}" closes when its recipe is deleted under it`, async () => {
    await start();
    click('Soup');
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    intercept = (method) => (method === 'DELETE' ? gate.then(() => json(200, { deleted: true })) : undefined);
    click('Delete Recipe');
    click('Confirm Delete');
    fireEvent.click(screen.getAllByRole('button', { name })[0]);
    await settle();
    assert.equal(dialogs().length, 2, 'open while the delete is under way');
    await act(async () => release());
    await toastIs('Recipe deleted');
    assert.deepEqual(dialogs(), []);
  });
}

test('the plan dialog stays while the recipe list is not known, and closes once its recipe is not in it', () => {
  const auth = {
    session: null,
    captureSession: () => () => true,
    expireSession: () => undefined,
    isDemo: false,
  };
  const props = (known) => ({ auth, view: 'recipes', recipes: known, notify: () => undefined });
  const { result, rerender } = renderHook(useKitchen, { initialProps: props([recipes[0]]) });
  act(() => result.current.openPlan(recipes[0], 2));
  rerender(props(null));
  assert.equal(result.current.dialog?.kind, 'plan');
  rerender(props([recipes[1]]));
  assert.equal(result.current.dialog, null);
});

test('a recipe opened from the plan opens over it', async () => {
  storePlan(planned('m1', 'r1', 'Soup', 4));
  await start();
  openView('Meal plan');
  fireEvent.click(await screen.findByRole('button', { name: 'Soup' }));
  assert.deepEqual(dialogs(), ['Soup']);
  click('Close');
  assert.equal(currentView(), 'Meal plan');
});

for (const name of ['Plan this recipe', 'Share recipe']) {
  test(`Escape and a click outside close "${name}" and not the recipe under it`, async () => {
    await start();
    click('Soup');
    for (const close of [
      (dialog) => fireEvent.keyDown(dialog, { key: 'Escape' }),
      (dialog) => fireEvent.click(dialog),
    ]) {
      fireEvent.click(screen.getAllByRole('button', { name })[0]);
      assert.equal(dialogs().length, 2);
      await settle();
      close(document.querySelectorAll('[role="dialog"]')[1]);
      await waitFor(() => assert.deepEqual(dialogs(), ['Soup']));
    }
  });
}

test('the week goes to the shopping list with its planned servings', async () => {
  storePlan(planned('m1', 'r1', 'Soup', 4), planned('m2', 'r2', 'Bread', 2), planned('m3', 'gone', 'Old pie', 2));
  await start();
  openView('Meal plan');
  fireEvent.click(await screen.findByRole('button', { name: 'Add this week to the shopping list' }));
  click('Add');
  await toastIs('Added 4 ingredients from 2 recipes to your shopping list.');
});

test('a planned recipe without ingredients is not counted among those added', async () => {
  recipes[1] = recipe('r2', 'Bread', { ingredients: [] });
  storePlan(planned('m1', 'r1', 'Soup', 4), planned('m2', 'r2', 'Bread', 2));
  await start();
  openView('Meal plan');
  fireEvent.click(await screen.findByRole('button', { name: 'Add this week to the shopping list' }));
  click('Add');
  await toastIs('Added 3 ingredients for 4 servings to your shopping list.');
});

/** Signs in and opens the meal plan, whatever the recipe list is doing. */
async function openPlanWithoutRecipes() {
  storePlan(planned('m1', 'r1', 'Soup', 4), planned('m2', 'gone', 'Old pie', 2));
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(ALICE) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await waitFor(() => assert.ok(document.querySelector('nav[aria-label="Views"]')));
  openView('Meal plan');
  await screen.findByText(/Soup/);
}
const mainText = () => document.querySelector('main').textContent;

test('planned recipes are not called deleted while the recipe list loads', async () => {
  const release = hold('GET', '/api/recipes');
  await openPlanWithoutRecipes();
  assert.doesNotMatch(mainText(), /deleted/i);
  assert.equal(button('Add this week to the shopping list').disabled, true);
  await release();
  await waitFor(() => assert.equal(button('Add this week to the shopping list').disabled, false));
  assert.match(mainText(), /deleted/i, 'the one that is really gone');
});

test('planned recipes are not called deleted after the recipe list failed to load', async () => {
  intercept = (method, path) => (path === '/api/recipes' ? json(400, { error: 'Down.' }) : undefined);
  await openPlanWithoutRecipes();
  await settle();
  assert.doesNotMatch(mainText(), /deleted/i);
  assert.equal(button('Add this week to the shopping list').disabled, true);
  openView('Recipes');
  assert.ok(button('Try again'), 'the load had failed by then');
});

test('a saved recipe that the search would hide clears the search and is shown', async () => {
  await start();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search recipes' }), { target: { value: 'soup' } });
  click('New Recipe');
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Stew' } });
  fireEvent.submit(document.querySelector('form'));
  await toastIs('Recipe saved. The search and filters were cleared to show it.');
  assert.ok(button('Stew'));
  assert.equal(screen.getByRole('searchbox', { name: 'Search recipes' }).value, '');
});

test('saved from another view, a recipe the search would hide is shown in the recipes', async () => {
  await start();
  const saveNew = (title) => {
    button('New Recipe').focus();
    click('New Recipe');
    const input = document.querySelector('input[name="title"]');
    fireEvent.change(input, { target: { value: title } });
    fireEvent.submit(input.closest('form')); // The list has a form of its own.
  };
  openView('Shopping list');
  saveNew('Stew');
  await toastIs('Recipe saved');
  await waitFor(() => assert.deepEqual(dialogs(), []));
  assert.equal(currentView(), 'Shopping list', 'the message says nothing of showing it');

  openView('Recipes');
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search recipes' }), { target: { value: 'soup' } });
  openView('Shopping list');
  saveNew('Pie');
  await toastIs('Recipe saved. The search and filters were cleared to show it.');
  await waitFor(() => assert.deepEqual(dialogs(), []));
  assert.equal(currentView(), 'Recipes');
  assert.ok(button('Pie'));
  assert.ok(document.activeElement === button('New Recipe'), 'focus is back where the form was opened');
});

for (const name of ['Plan this recipe', 'Share recipe']) {
  test(`"${name}" left open and the view are gone for the next person`, async () => {
    await start();
    openView('Shopping list');
    openView('Meal plan');
    openView('Recipes');
    click('Soup');
    fireEvent.click(screen.getAllByRole('button', { name })[0]);
    assert.equal(dialogs().length, 2);
    await settle();
    fireEvent.click(document.querySelector('header button[aria-label="Sign out"]'));
    await signInAs(BOB);
    assert.deepEqual(dialogs(), []);
    assert.equal(document.querySelector('[aria-current="page"]').textContent, 'Recipes');
  });
}

/**
 * Ends the session while a document has an unsaved change, with a 401 on the recipe list. The app
 * reads that list again after a delete that failed. The other answers stay as they were set.
 */
async function expireSession() {
  const others = intercept;
  intercept = (method, path, ...rest) => {
    if (method === 'DELETE') return json(400, { error: 'Not deleted.' });
    return path === '/api/recipes' ? json(401, { error: 'Unauthorized' }) : others(method, path, ...rest);
  };
  openDelete('delete-recipes');
  fireEvent.click(submitDelete());
  await screen.findByText(EXPIRED);
}

test('a 401 on a document with nothing unsaved ends the session, and only the sign-in page says so', async () => {
  await start();
  const told = watchToast();
  intercept = (method, path) => (path === '/api/recipes' ? undefined : json(401, { error: 'Unauthorized' }));
  // The dialog reads both documents, and neither is on screen.
  click('Account');
  click(/^Delete My Data/);
  await screen.findByText(EXPIRED);
  await settle();
  assert.deepEqual(told, []);
});

test('the next person starts at the recipes, and gets none of an addition still waiting', async () => {
  await start();
  const release = hold('GET', '/api/shopping-list');
  click('Soup');
  click('Add to shopping list');
  click('Close');
  openView('Shopping list');
  await expireSession();
  await release();
  intercept = () => undefined;
  requests = [];
  await signInAs(BOB);
  await settle();
  assert.equal(document.querySelector('[aria-current="page"]').textContent, 'Recipes');
  assert.ok(document.activeElement !== document.querySelector('main'), 'focus was not moved');
  assert.doesNotMatch(toast(), /ingredient/);
  assert.deepEqual(requests.filter((r) => /shopping-list|meal-plan/.test(r)), []);
  assert.deepEqual(listItems(), []);
  // An addition still waiting would be told as soon as the next person's list has loaded.
  openView('Shopping list');
  await screen.findByText('Nothing to buy');
  await settle();
  assert.doesNotMatch(toast(), /ingredient/);
});

test('signing out right after an addition saves it first', async () => {
  await start();
  click('Soup');
  click('Add to shopping list');
  await toastIs('Added 3 ingredients for 2 servings to your shopping list.');
  assert.equal(listItems().length, 0, 'the save is still to come');
  signOut();
  signOut();
  // Signing out waits up to 3 seconds for the save.
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ }, { timeout: 5000 });
  assert.equal(listItems().length, 3);
  await waitFor(() => assert.equal(msal.callsTo('logoutPopup').length, 1));
});

const signOut = () => fireEvent.click(document.querySelector('header button[aria-label="Sign out"]'));
const isSignedOut = () => screen.queryByRole('button', { name: /Sign In \/ Create Account/ }) !== null;
const LIST_UNSAVED = 'Your last change to the shopping list is not saved yet. Sign out again to leave without it.';
const failSaves = (status) => {
  intercept = (method) => (method === 'PUT' ? json(status, { error: 'Refused.' }) : undefined);
};
async function addToList(title) {
  click(title);
  click('Add to shopping list');
  await waitFor(() => assert.match(toast(), /^Added /));
  click('Close');
}

test('a save too slow for the sign-out keeps the person signed in, and the second click leaves at once', async () => {
  await start();
  await addToList('Soup');
  hold('PUT', '/api/shopping-list');
  signOut();
  await waitFor(() => assert.equal(toast(), LIST_UNSAVED), { timeout: 5000 });
  assert.equal(isSignedOut(), false);
  assert.deepEqual(msal.callsTo('logoutPopup'), []);
  signOut();
  assert.equal(isSignedOut(), true, 'within the click, for the pop-up');
  await waitFor(() => assert.equal(msal.callsTo('logoutPopup').length, 1));
});

for (const [status, what] of [
  [503, 'failed and waits for its retry'],
  [400, 'was refused for good'],
  [413, 'was too large'],
  [401, 'was refused because the sign-in ran out'],
]) {
  test(`signing out tells of a save that ${what}, and leaves only at the second click`, async () => {
    await start();
    failSaves(status);
    await addToList('Soup');
    await waitFor(() => assert.match(toast(), /^Your last changes to the shopping list are not saved\./), { timeout: 3000 });
    signOut();
    await toastIs(LIST_UNSAVED);
    assert.equal(isSignedOut(), false);
    const saves = sent('PUT', '/api/shopping-list');
    signOut();
    assert.equal(isSignedOut(), true);
    await waitFor(() => assert.equal(msal.callsTo('logoutPopup').length, 1));
    assert.equal(sent('PUT', '/api/shopping-list'), saves, 'it did not try and wait again');
  });
}

test('a change made after the warning is asked about again, and names both documents', async () => {
  storePlan(planned('m1', 'r1', 'Soup', 4));
  await start();
  failSaves(400);
  await addToList('Soup');
  signOut();
  await toastIs(LIST_UNSAVED);
  openView('Meal plan');
  fireEvent.click(await screen.findByRole('button', { name: /^Remove/ }));
  signOut();
  await toastIs(
    'Your last changes to the meal plan and the shopping list are not saved yet. Sign out again to leave without them.'
  );
  assert.equal(isSignedOut(), false);
  signOut();
  assert.equal(isSignedOut(), true);
});

test('an addition pressed again after the warning is asked about again', async () => {
  await start();
  failPath('/api/shopping-list');
  click('Soup');
  click('Add to shopping list');
  await toastIs(NOT_LOADED);
  signOut();
  await toastIs(LIST_UNSAVED);
  click('Increase servings');
  click('Add to shopping list');
  await toastIs(NOT_LOADED);
  signOut();
  await toastIs(LIST_UNSAVED);
  assert.equal(isSignedOut(), false);
  signOut();
  assert.equal(isSignedOut(), true);
});

test('"Sign Out This Device" in the account window asks about an unsaved change too', async () => {
  await start();
  failSaves(400);
  await addToList('Soup');
  click('Account');
  click('Sign Out This Device');
  await toastIs(LIST_UNSAVED);
  assert.equal(isSignedOut(), false);
  click('Sign Out This Device');
  assert.equal(isSignedOut(), true);
});

test('"Leave Demo and Sign In" asks about an unsaved change too, in the words of the demo', async () => {
  window.history.replaceState(null, '', '/?demo');
  render(h(App));
  await screen.findByRole('button', { name: 'Smoky Tomato Shakshuka' });
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = localStorage;
  const full = {
    getItem: (key) => storage.getItem(key),
    setItem: () => {
      throw new DOMException('Full.', 'QuotaExceededError');
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: full });
  try {
    await addToList('Smoky Tomato Shakshuka');
    click('Account');
    click('Leave Demo and Sign In');
    await toastIs('Your last change to the shopping list is not saved yet. Leave the demo again to leave without it.');
    assert.equal(isSignedOut(), false);
    click('Leave Demo and Sign In');
    await waitFor(() => assert.equal(isSignedOut(), true));
  } finally {
    Object.defineProperty(globalThis, 'localStorage', real);
  }
});

test('once the change is saved after the warning, a sign-out has nothing to ask', async () => {
  await start();
  failSaves(400);
  await addToList('Soup');
  signOut();
  await toastIs(LIST_UNSAVED);
  intercept = () => undefined;
  await addToList('Bread');
  signOut();
  await waitFor(() => assert.equal(isSignedOut(), true));
  assert.equal(listItems().length, 4);
});

test('a sign-out still waiting when the session expires does not sign the next person out', async () => {
  await start();
  await addToList('Soup');
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method) => (method === 'PUT' ? gate.then(() => json(503, { error: 'Late.' })) : undefined);
  signOut();
  await expireSession();
  intercept = (method) => (method === 'PUT' ? gate.then(() => json(503, { error: 'Late.' })) : undefined);
  await signInAs(BOB);
  await act(async () => release());
  await settle();
  assert.equal(isSignedOut(), false);
  assert.doesNotMatch(toast(), /not saved/, "the first person's change is not the next one's business");
  assert.deepEqual(msal.callsTo('logoutPopup'), []);
  signOut();
  await waitFor(() => assert.equal(isSignedOut(), true));
});

test('signing out tells of an addition that another device left no room for, and then leaves', async () => {
  await start();
  await addToList('Soup');
  stored['/api/shopping-list'] = { body: { items: fullList() }, etag: '"v9"', version: 9 };
  signOut();
  await toastIs(
    'The shopping list is full, so 3 items were not added: food a, food b and food c. Sign out again to leave.'
  );
  assert.equal(isSignedOut(), false);
  signOut();
  assert.equal(isSignedOut(), true);
});

test('a change dropped while the sign-out waits is told instead of leaving', async () => {
  const saved = { saving: false, problem: null, saveNow: async () => true };
  const told = [];
  let left = 0;
  const props = (mealPlan) => ({
    auth: { captureSession: () => () => true, isDemo: false },
    mealPlan,
    shoppingList: saved,
    notify: (message) => told.push(message),
  });
  const waits = [];
  const saveNow = () => new Promise((resolve) => waits.push(resolve));
  const finish = (stored) => waits[0](stored);
  const view = renderHook(useSignOutWhenSaved, { initialProps: props({ ...saved, saving: true, saveNow }) });
  const leave = () => act(async () => void view.result.current.signOutWhenSaved(async () => void left++));
  await leave();
  await leave();
  assert.equal(waits.length, 1, 'a second click meanwhile starts no second wait');
  // Nothing is left to save, but only because the change did not fit any more.
  view.rerender(props({ ...saved, problem: 'One of your changes was not kept.' }));
  await act(async () => finish(false));
  assert.deepEqual(told, ['One of your changes was not kept. Sign out again to leave.']);
  assert.equal(left, 0);
  await leave();
  assert.equal(left, 1);
});

test('a problem told before the sign-out does not hold it up once the change is saved', async () => {
  const saved = { saving: false, problem: null, saveNow: async () => true };
  const old = { ...saved, problem: 'One of your changes was not kept.' };
  const told = [];
  let left = 0;
  let finish;
  const saveNow = () => new Promise((resolve) => (finish = resolve));
  const props = (mealPlan) => ({
    auth: { captureSession: () => () => true, isDemo: false },
    mealPlan,
    shoppingList: saved,
    notify: (message) => told.push(message),
  });
  const view = renderHook(useSignOutWhenSaved, { initialProps: props({ ...old, saving: true, saveNow }) });
  await act(async () => void view.result.current.signOutWhenSaved(async () => void left++));
  assert.equal(left, 0, 'it waits for the save');
  view.rerender(props(old));
  await act(async () => finish(false)); // The store's answer while it still tells of that change.
  assert.deepEqual(told, []);
  assert.equal(left, 1);
});

test('emptying the list drops the additions still waiting for it, without calling them added', async () => {
  intercept = (method, path) => (path === '/api/shopping-list' ? json(400, { error: 'Down.' }) : undefined);
  const told = [];
  const notify = (message) => told.push(message);
  const auth = {
    session: { userId: 'u1', storage: 'cosmos' },
    captureSession: () => () => true,
    expireSession: () => undefined,
    isDemo: false,
  };
  const { result } = renderHook(() => useKitchen({ auth, view: 'recipes', recipes: null, notify }));
  act(() => result.current.addRecipe(recipe('r1', 'Soup'), 2));
  await waitFor(() => assert.equal(result.current.shoppingList.status, 'failed'));
  act(() => result.current.shoppingList.clear());
  await settle();
  assert.equal(result.current.shoppingList.status, 'ready');
  assert.deepEqual(told.filter((message) => /^Added/.test(message)), []);
});

/** Opens the delete dialog, ticks `boxes` by name and types the confirmation. */
function openDelete(...boxes) {
  click('Account');
  click(/^Delete My Data/);
  for (const name of boxes) fireEvent.click(document.querySelector(`input[name="${name}"]`));
  fireEvent.change(document.querySelector('input[name="confirmDeleteAll"]'), { target: { value: 'DELETE' } });
}
const submitDelete = () => document.querySelector('[role="dialog"] button[type="submit"]');
/** The API's side of the delete: empties the chosen documents and confirms the parts. */
function answerDeletes() {
  intercept = (method, path, init, url) => {
    if (method !== 'DELETE') return undefined;
    const deletedParts = new URL(url, 'http://localhost').searchParams.get('parts').split(',');
    if (deletedParts.includes('mealPlan')) {
      stored['/api/meal-plan'] = { body: { entries: [] }, etag: '"none"', version: 0 };
    }
    if (deletedParts.includes('shoppingList')) {
      stored['/api/shopping-list'] = { body: { items: [] }, etag: '"none"', version: 0 };
    }
    return json(200, { deletedCount: deletedParts.includes('recipes') ? 2 : 0, deletedParts });
  };
}

test('deleting everything waits for a list save, then empties the recipes, the plan and the list', async () => {
  storePlan(planned('m1', 'r1', 'Soup', 4));
  await start();
  click('Soup');
  click('Add to shopping list');
  await toastIs('Added 3 ingredients for 2 servings to your shopping list.');
  click('Close');
  const release = hold('PUT', '/api/shopping-list');
  openDelete('deleteEverything');
  assert.equal(submitDelete().disabled, true, 'the list is being saved');
  await waitFor(() => assert.equal(sent('PUT', '/api/shopping-list'), 1), { timeout: 3000 });
  await release();
  await waitFor(() => assert.equal(submitDelete().disabled, false));
  assert.equal(listItems().length, 3);

  answerDeletes();
  fireEvent.click(submitDelete());
  await waitFor(() => assert.deepEqual(dialogs(), []));
  assert.match(toast(), /^Deleted /);
  assert.ok(screen.queryByRole('button', { name: 'Soup' }) === null, 'the recipe is gone');
  openView('Shopping list');
  assert.ok(await screen.findByText('Nothing to buy'));
  openView('Meal plan');
  assert.doesNotMatch(mainText(), /Soup/);
});

test('deleting only the shopping list drops an addition still waiting, and keeps the recipes and the plan', async () => {
  storePlan(planned('m1', 'r1', 'Soup', 4));
  await start();
  intercept = (method, path) => (path === '/api/shopping-list' ? json(400, { error: 'Down.' }) : undefined);
  click('Soup');
  click('Add to shopping list');
  await toastIs('Your shopping list could not be loaded. Open Shopping list to try again.');
  click('Close');
  openDelete('delete-shoppingList');
  await waitFor(() => assert.equal(submitDelete().disabled, false));
  answerDeletes();
  const told = [];
  const observer = new MutationObserver(() => told.push(toast()));
  observer.observe(document.querySelector('.toast'), { childList: true, characterData: true, subtree: true });
  fireEvent.click(submitDelete());
  await waitFor(() => assert.deepEqual(dialogs(), []));
  await settle();
  observer.disconnect();
  assert.match(toast(), /^Deleted /);
  assert.deepEqual(told.filter((text) => /^Added/.test(text)), [], 'the addition was dropped, not made');
  assert.ok(button('Soup'));
  openView('Shopping list');
  assert.ok(await screen.findByText('Nothing to buy'));
  openView('Meal plan');
  assert.match(mainText(), /Soup/);
});

test('the demo adds and plans in this browser, sends nothing, and has no Share', async () => {
  window.history.replaceState(null, '', '/?demo');
  render(h(App));
  fireEvent.click(await screen.findByRole('button', { name: 'Smoky Tomato Shakshuka' }));
  assert.equal(screen.queryAllByRole('button', { name: 'Share recipe' }).length, 0);
  click('Add to shopping list');
  await waitFor(() => assert.match(toast(), /^Added \d+ ingredients for \d+ servings to your shopping list\.$/));
  click('Plan this recipe');
  const dialog = document.querySelectorAll('[role="dialog"]')[1];
  await waitFor(() => assert.equal(dialog.querySelector('button[type="submit"]').disabled, false));
  fireEvent.click(dialog.querySelector('button[type="submit"]'));
  const kept = (name) => localStorage.getItem(`recipe-vault.${name}.v1.demo-user`);
  await waitFor(() => assert.match(kept('meal-plan') ?? '', /Shakshuka/));
  await waitFor(() => assert.match(kept('shopping-list') ?? '', /Shakshuka/), { timeout: 3000 });
  assert.deepEqual(requests, []);

  click('Close');
  click('Account');
  const account = screen.getByRole('dialog').textContent;
  assert.match(account, /Demo recipes, the meal plan and the shopping list are saved only in this browser/);
  assert.match(account, /Sharing a recipe by link needs an account, because the link opens the recipe from the recipe service\./);
});

test('the demo has the row of views', async () => {
  window.history.replaceState(null, '', '/?demo');
  render(h(App));
  await screen.findByRole('button', { name: 'Smoky Tomato Shakshuka' });
  assert.equal(currentView(), 'Recipes');
  openView('Shopping list');
  assert.ok(await screen.findByText('Nothing to buy'));
  openView('Meal plan');
  assert.ok(await screen.findByRole('heading', { name: 'Meal plan', level: 2 }));
});

test('the demo, where nobody signs out, says how to leave it', () => {
  assert.equal(
    unsavedMessage(['meal plan'], true),
    'Your last change to the meal plan is not saved yet. Leave the demo again to leave without it.'
  );
  assert.equal(droppedMessage('Not kept.', true), 'Not kept. Leave the demo again to leave.');
});

test('the messages count recipes and servings, not planned entries', () => {
  const soup = { recipe: recipe('r1', 'Soup'), factor: 2 };
  const again = { recipe: recipe('r1', 'Soup'), factor: 1 };
  const bread = { recipe: recipe('r2', 'Bread'), factor: 1 };
  const none = { recipe: recipe('r3', 'Water', { servings: 0, ingredients: [] }), factor: 1 };
  assert.equal(
    addedMessage([soup, again], { added: 6, leftOut: 0 }),
    'Added 6 ingredients for 6 servings to your shopping list.'
  );
  assert.equal(
    addedMessage([soup, again, bread], { added: 9, leftOut: 1 }),
    'Added 9 ingredients from 2 recipes to your shopping list. 1 was left out because the list is full. Clear the done items or delete some to make room.'
  );
  assert.equal(
    addedMessage([soup, none], { added: 3, leftOut: 0 }),
    'Added 3 ingredients for 4 servings to your shopping list.'
  );
  assert.equal(addedMessage([none], { added: 2, leftOut: 0 }), 'Added 2 ingredients to your shopping list.');
  assert.equal(addedMessage([none, bread], { added: 0, leftOut: 0 }), 'These recipes have no ingredients to add.');
  assert.equal(hasIngredients([none]), false);
  assert.equal(hasIngredients([none, bread]), true);
});
