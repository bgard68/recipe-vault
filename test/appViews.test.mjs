// The row of views in the real App, in local-preview mode against a scripted API: which view shows,
// where focus and the page go, when each document is asked for, and the toast's status element.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { dayOf } from '../src/utils/calendarDays.ts';

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const originalFetch = globalThis.fetch;
const originalScrollTo = window.scrollTo;
let restores;
/** Every request, as "GET /api/...". */
let requests;
let scrolls;
let recipes;
let planEntries;
/** Resolves when a POST or DELETE may be answered. */
let mayAnswer;

const recipe = (id, title, favorite) => ({
  id,
  userId: 'local-preview',
  title,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

async function answerWrite(method, init) {
  await mayAnswer;
  if (method === 'DELETE') return json(200, { deleted: true });
  return json(201, recipe('copy', JSON.parse(init.body).title, false), { ETag: '"v1"' });
}

beforeEach(() => {
  recipes = [];
  planEntries = [];
  mayAnswer = Promise.resolve();
  requests = [];
  scrolls = [];
  window.scrollTo = (...to) => scrolls.push(to);
  globalThis.fetch = async () => json(200, { storage: 'cosmos' });
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  const deps = {
    getToken: async () => null,
    retry: {
      fetch: async (url, init) => {
        const path = new URL(url, 'http://localhost').pathname;
        const method = init.method ?? 'GET';
        requests.push(`${method} ${path}`);
        if (method !== 'GET') return answerWrite(method, init);
        if (path === '/api/meal-plan') return json(200, { entries: planEntries }, { ETag: '"none"' });
        if (path === '/api/shopping-list') return json(200, { items: [] }, { ETag: '"none"' });
        return json(200, { storage: 'cosmos', recipes, etags: {}, continuationToken: null });
      },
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
  window.scrollTo = originalScrollTo;
  sessionStorage.clear();
});

const viewButton = (name) => [...document.querySelectorAll('nav[aria-label="Views"] button')].find((b) => b.textContent === name);
const current = () =>
  [...document.querySelectorAll('nav[aria-label="Views"] [aria-current="page"]')].map((b) => b.textContent);
const main = () => document.querySelector('main');
const kitchenRequests = () => requests.filter((r) => /meal-plan|shopping-list/.test(r));

async function open() {
  render(h(App));
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'New Recipe' }).disabled, false));
}

test('the app opens on the recipes, without moving focus, and asks for no other document', async () => {
  await open();
  assert.deepEqual(current(), ['Recipes']);
  assert.equal(main().getAttribute('aria-label'), 'Recipes');
  assert.ok(screen.getByRole('searchbox', { name: 'Search recipes' }));
  assert.ok(document.activeElement !== main(), 'focus was not moved');
  assert.deepEqual(scrolls, []);
  assert.deepEqual(kitchenRequests(), []);
});

for (const [name, path, other] of [
  ['Meal plan', '/api/meal-plan', '/api/shopping-list'],
  ['Shopping list', '/api/shopping-list', '/api/meal-plan'],
]) {
  test(`${name} takes the place of the recipes, gets focus, and loads only its own document`, async () => {
    await open();
    fireEvent.click(viewButton(name));
    await waitFor(() => assert.ok(screen.getByRole('heading', { name, level: 2 })));
    assert.deepEqual(current(), [name]);
    assert.equal(main().getAttribute('aria-label'), name);
    assert.ok(document.activeElement === main(), 'focus is on the main area');
    assert.deepEqual(scrolls, [[0, 0]]);
    assert.ok(screen.queryByRole('searchbox', { name: 'Search recipes' }) === null, 'the search is gone');
    assert.ok(requests.includes(`GET ${path}`));
    assert.ok(!requests.includes(`GET ${other}`));
    assert.ok(screen.getByRole('button', { name: 'New Recipe' }), 'the header stays the same');
  });
}

test('focus on the main area does not scroll by itself: the page goes to its top instead', async () => {
  await open();
  const element = main();
  const focusedWith = [];
  element.focus = (options) => focusedWith.push(options);
  fireEvent.click(viewButton('Meal plan'));
  assert.ok(main() === element, 'the main area stays the same element');
  assert.deepEqual(focusedWith, [{ preventScroll: true }]);
  assert.deepEqual(scrolls, [[0, 0]]);
});

test('pressing the current view again moves neither focus nor the page', async () => {
  await open();
  viewButton('Recipes').focus();
  fireEvent.click(viewButton('Recipes'));
  assert.ok(document.activeElement === viewButton('Recipes'), 'focus stays on the button');
  assert.deepEqual(scrolls, []);
});

test('a document is not loaded again when its view is opened a second time', async () => {
  await open();
  for (const name of ['Meal plan', 'Recipes', 'Meal plan']) {
    fireEvent.click(viewButton(name));
    if (name === 'Meal plan') await waitFor(() => assert.ok(screen.getByRole('heading', { name, level: 2 })));
  }
  assert.deepEqual(kitchenRequests(), ['GET /api/meal-plan']);
});

test('the search is still there after a look at another view', async () => {
  await open();
  const search = () => screen.getByRole('searchbox', { name: 'Search recipes' });
  fireEvent.change(search(), { target: { value: 'soup' } });
  fireEvent.click(viewButton('Shopping list'));
  fireEvent.click(viewButton('Recipes'));
  assert.equal(search().value, 'soup');
});

const button = (name) => screen.getByRole('button', { name });
/** As a user does: a click focuses the button. */
const press = (element) => {
  element.focus();
  fireEvent.click(element);
};
const toast = () => document.querySelector('.toast').textContent;
const dialogCount = () => document.querySelectorAll('[role="dialog"]').length;
const COPIED = 'Copy saved as "Soup (Copy)".';
const CLEARED = `${COPIED} The search and filters were cleared to show the copy.`;

/** Holds the answer to the next writes until the returned function is called. */
function holdWrites() {
  let release;
  mayAnswer = new Promise((resolve) => (release = resolve));
  return () => act(async () => release());
}

/** Two recipes, both planned today, with a filter that hides every copy: copies are no favorites. */
async function openFavorites() {
  recipes = [recipe('r1', 'Soup', true), recipe('r2', 'Bread', false)];
  planEntries = [{ id: 'm1', date: dayOf(new Date()), recipeId: 'r1', title: 'Soup', servings: 2 }];
  await open();
  await screen.findByRole('button', { name: 'Soup' });
  fireEvent.click(screen.getByRole('searchbox', { name: 'Search recipes' }));
  fireEvent.click(button('Favorites'));
  assert.ok(screen.queryByRole('button', { name: 'Bread' }) === null, 'the filter is on');
}
async function openFromPlan() {
  fireEvent.click(viewButton('Meal plan'));
  press(await screen.findByRole('button', { name: 'Soup' }));
}

test('a copy saved after its window was closed leaves the user in the view they went to', async () => {
  await openFavorites();
  const release = holdWrites();
  press(button('Soup'));
  press(button('Duplicate recipe'));
  press(button('Close'));
  fireEvent.click(viewButton('Shopping list'));
  const field = await screen.findByRole('textbox', { name: 'Add an item' });
  field.focus();
  fireEvent.change(field, { target: { value: 'oat mi' } });
  await release();
  await waitFor(() => assert.equal(toast(), COPIED));
  assert.deepEqual(current(), ['Shopping list']);
  assert.ok(document.activeElement === field, 'focus is still in the field');
  assert.equal(field.value, 'oat mi');
  fireEvent.click(viewButton('Recipes'));
  assert.ok(button('Soup (Copy)'), 'no filter hides the copy');
});

test('a copy saved after the user went back to the recipes is shown there, and the message says so', async () => {
  await openFavorites();
  await openFromPlan();
  const release = holdWrites();
  press(button('Duplicate recipe'));
  press(button('Close'));
  fireEvent.click(viewButton('Recipes'));
  await release();
  await waitFor(() => assert.equal(toast(), CLEARED));
  assert.ok(button('Soup (Copy)'));
});

test('a copy made in a window over the meal plan leaves the plan on screen, whose recipe gets focus when it closes', async () => {
  await openFavorites();
  await openFromPlan();
  press(button('Duplicate recipe'));
  await waitFor(() => assert.equal(toast(), `${COPIED} You're still viewing the original.`));
  assert.deepEqual(current(), ['Meal plan']);
  assert.equal(dialogCount(), 1);
  assert.ok(screen.queryByRole('dialog', { name: 'Soup' }) !== null, 'the window still shows the original');
  assert.ok(document.activeElement === button('Duplicate recipe'), 'focus stays on the button');
  press(button('Close'));
  assert.ok(document.activeElement === button('Soup'), 'the button that opened the window has focus again');
  fireEvent.click(viewButton('Recipes'));
  assert.ok(button('Soup (Copy)'), 'no filter hides the copy');
});

for (const planning of [false, true]) {
  test(`after a delete${planning ? ' with the plan dialog open' : ''}, focus goes to the main area`, async () => {
    await openFavorites();
    press(button('Soup'));
    const release = holdWrites();
    press(button('Delete Recipe'));
    press(button('Confirm Delete'));
    if (planning) press(button('Plan this recipe'));
    assert.equal(dialogCount(), planning ? 2 : 1);
    await release();
    await waitFor(() => assert.equal(dialogCount(), 0));
    assert.ok(document.activeElement === main(), 'the recipe that opened the window is gone');
  });
}

test('a recipe window that closes with its opener still there, or for the form, leaves focus to them', async () => {
  await openFavorites();
  press(button('Soup'));
  press(button('Close'));
  assert.ok(document.activeElement === button('Soup'), 'the recipe has focus again');
  press(button('Soup'));
  press(button('Edit Recipe'));
  assert.equal(dialogCount(), 1);
  assert.ok(document.querySelector('[role="dialog"]').contains(document.activeElement), 'focus is in the form');
});

test('the status element of the toast is in the page before there is a message', async () => {
  await open();
  const toast = document.querySelector('.toast');
  assert.equal(toast.getAttribute('role'), 'status');
  assert.equal(toast.childNodes.length, 0, 'empty, so that .toast:empty hides its box');
});
