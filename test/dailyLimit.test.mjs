// The API's daily limits in the real App: a 429 whose Retry-After runs to midnight UTC, on every
// screen, and a recipe list that is cut off part-way because the limit ran out while it was sent.
// Each screen must say what is true, send nothing again by itself, and keep what was typed.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { dayOf } from '../src/utils/calendarDays.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';

const recipe = (id, title) => ({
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
  ingredients: [{ id: 'i1', amount: '1', unit: 'cup', item: 'stock' }],
  steps: ['Boil'],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const LIMIT = "You have reached today's limit. It resets at midnight UTC.";
const usedUp = () => json(429, { error: LIMIT }, { 'Retry-After': '36000' });
const DAMAGED = 'The answer from the recipe service was cut off or damaged. Please try again.';

const pageOf = (recipes, continuationToken = null) => ({ storage: 'cosmos', recipes, etags: {}, continuationToken });
/** The ways an answer can break off: the connection fails, the text ends early, or nothing came. */
const CUT_OFF = {
  // A browser rejects the body read with a TypeError; happy-dom has an error of its own for it.
  'whose connection fails part-way': (body) =>
    Object.assign(json(200, body), { json: () => Promise.reject(new TypeError('network error')) }),
  'whose JSON ends early': (body) => new Response(JSON.stringify(body).slice(0, -30), { status: 200 }),
  'with nothing in it': () => new Response('', { status: 200 }),
};

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
let restores;
let msal;
let stored;
let requests;
/** Replaces an answer: (method, path, url) => Response | undefined. */
let intercept;

async function api(url, init) {
  const { pathname } = new URL(url, 'http://localhost');
  const method = init.method ?? 'GET';
  requests.push(`${method} ${pathname}`);
  const special = intercept(method, pathname, String(url));
  if (special) return special;
  if (stored[pathname]) return json(200, stored[pathname], { ETag: '"v1"' });
  if (pathname.endsWith('/share')) return json(200, { shared: false });
  if (method === 'POST') return json(201, recipe('new', JSON.parse(init.body).title), { ETag: '"v1"' });
  return json(200, pageOf([recipe('r1', 'Soup'), recipe('r2', 'Bread')]));
}

beforeEach(() => {
  stored = { '/api/meal-plan': { entries: [] }, '/api/shopping-list': { items: [] } };
  requests = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = async (url, init) =>
    String(url).endsWith('/api/health') ? json(200, { storage: 'cosmos' }) : api(url, init ?? {});
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: () => undefined,
  });
  // `sleep` returns at once, so a request that is sent again by itself shows up in `requests`.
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

const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const toastIs = (text) => waitFor(() => assert.equal(document.querySelector('.toast').textContent, text));
const openView = (name) => fireEvent.click(within(document.querySelector('nav[aria-label="Views"]')).getByText(name));
const sent = (method, path) => requests.filter((r) => r === `${method} ${path}`).length;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
const field = (name) => document.querySelector(`[name="${name}"]`);
const alertText = async () => (await screen.findByRole('alert')).textContent;

async function start() {
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(account('alice')) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
}
async function startWithList() {
  await start();
  await screen.findByRole('button', { name: 'Soup' });
}
/** From now on every request to these is refused for the day. */
const refuse = (method, path) => {
  intercept = (m, p) => (m === method && p === path ? usedUp() : undefined);
};
const nothingShown = () => {
  for (const title of ['Soup', 'Bread']) assert.equal(screen.queryByRole('button', { name: title }), null, title);
};

// ---- Loading the recipe list ----

test('the first list load says the limit in the API\'s words, once, and a recipe can still be saved', async () => {
  refuse('GET', '/api/recipes');
  await start();
  assert.match(await alertText(), new RegExp(`Couldn't load your recipes${LIMIT}`));
  await settle();
  assert.equal(sent('GET', '/api/recipes'), 1, 'not sent again by itself');

  click('Try again');
  assert.match(await alertText(), new RegExp(LIMIT));
  await settle();
  assert.equal(sent('GET', '/api/recipes'), 2, 'one press, one request');

  click('New Recipe');
  fireEvent.change(field('title'), { target: { value: 'Pie' } });
  fireEvent.change(field('ingredientItem'), { target: { value: 'flour' } });
  fireEvent.change(field('step'), { target: { value: 'Bake' } });
  click('Create Recipe');
  await waitFor(() => assert.match(document.querySelector('.toast').textContent, /^Recipe saved/));
});

test('a limit reached on the second page shows no part of the list', async () => {
  intercept = (method, path, url) => {
    if (path !== '/api/recipes') return undefined;
    return url.includes('continuation=') ? usedUp() : json(200, pageOf([recipe('r1', 'Soup')], 'next'));
  };
  await start();
  assert.match(await alertText(), new RegExp(LIMIT));
  nothingShown();
  await settle();
  assert.equal(sent('GET', '/api/recipes'), 2);
});

for (const [how, cutOff] of Object.entries(CUT_OFF)) {
  test(`a list ${how} shows a plain message and no recipe, and is not asked for again`, async () => {
    intercept = (method, path) => (path === '/api/recipes' ? cutOff(pageOf([recipe('r1', 'Soup')])) : undefined);
    await start();
    assert.equal(await alertText(), `Couldn't load your recipes${DAMAGED} Try again`);
    nothingShown();
    await settle();
    assert.equal(sent('GET', '/api/recipes'), 1);

    intercept = () => undefined;
    click('Try again');
    await screen.findByRole('button', { name: 'Bread' });
  });

  test(`a second page ${how} shows a plain message and nothing of the first page`, async () => {
    intercept = (method, path, url) => {
      if (path !== '/api/recipes') return undefined;
      const second = url.includes('continuation=');
      return second ? cutOff(pageOf([recipe('r2', 'Bread')])) : json(200, pageOf([recipe('r1', 'Soup')], 'next'));
    };
    await start();
    assert.equal(await alertText(), `Couldn't load your recipes${DAMAGED} Try again`);
    nothingShown();
    await settle();
    assert.equal(sent('GET', '/api/recipes'), 2);
  });
}

for (const [how, answer] of [['is refused for the day', usedUp], ['is cut off', () => CUT_OFF['whose JSON ends early'](pageOf([recipe('r3', 'Cake')]))]]) {
  test(`when the meal plan's quiet list read ${how}, it says so once and the list stays`, async () => {
    const entry = { id: 'm1', date: dayOf(new Date()), recipeId: 'r3', title: 'Cake', servings: 2 };
    stored['/api/meal-plan'] = { entries: [entry] };
    await startWithList();
    intercept = (method, path) => (path === '/api/recipes' ? answer() : undefined);
    openView('Meal plan');
    await waitFor(() => assert.equal(sent('GET', '/api/recipes'), 2));
    await settle();
    assert.equal(sent('GET', '/api/recipes'), 2, 'not asked for again by itself');
    const plan = document.querySelector('section[aria-label="Meal plan"]').textContent;
    assert.match(plan, /Cake.*This recipe could not be loaded\./);
    assert.doesNotMatch(plan, /was deleted/, 'nobody knows that');
    openView('Recipes');
    assert.ok(button('Soup') && button('Bread'));
  });
}

// ---- Changing recipes ----

test('a new recipe that is refused stays in the form', async () => {
  await startWithList();
  refuse('POST', '/api/recipes');
  click('New Recipe');
  fireEvent.change(field('title'), { target: { value: 'Pie' } });
  fireEvent.change(field('ingredientItem'), { target: { value: 'flour' } });
  fireEvent.change(field('step'), { target: { value: 'Bake' } });
  click('Create Recipe');
  assert.equal(await alertText(), LIMIT);
  await settle();
  assert.equal(sent('POST', '/api/recipes'), 1);
  assert.deepEqual([field('title').value, field('ingredientItem').value, field('step').value], ['Pie', 'flour', 'Bake']);
  assert.equal(button('Create Recipe').disabled, false);
});

test('an edit that is refused stays in the form', async () => {
  await startWithList();
  refuse('PUT', '/api/recipes/r1');
  click('Soup');
  click('Edit recipe');
  fireEvent.change(field('title'), { target: { value: 'Better soup' } });
  click('Save Changes');
  assert.equal(await alertText(), LIMIT);
  await settle();
  assert.equal(sent('PUT', '/api/recipes/r1'), 1);
  assert.equal(field('title').value, 'Better soup');
});

test('favorite, rating, duplicate and delete say the limit and leave the recipe as it was', async () => {
  await startWithList();
  let refusals = 0;
  // Numbered, so that each message is known to be about its own request.
  intercept = (method) =>
    method === 'GET' ? undefined : json(429, { error: `${LIMIT} (${++refusals})` }, { 'Retry-After': '36000' });
  click('Soup');
  for (const [index, [press, request]] of [
    [() => click('Toggle favorite'), 'PUT /api/recipes/r1'],
    [() => click('Rate 4 stars'), 'PUT /api/recipes/r1'],
    [() => click('Duplicate recipe'), 'POST /api/recipes'],
    [() => (click('Delete Recipe'), click('Confirm Delete')), 'DELETE /api/recipes/r1'],
  ].entries()) {
    requests = [];
    press();
    await toastIs(`${LIMIT} (${index + 1})`);
    await settle();
    assert.deepEqual(requests, [request], 'sent once');
  }
  assert.equal(button('Toggle favorite').getAttribute('aria-pressed') ?? 'false', 'false');
  click('Close');
  assert.equal(screen.getAllByRole('button', { name: 'Soup' }).length, 1);
});

test('a restore that is refused says so in its dialog, once', async () => {
  await startWithList();
  refuse('POST', '/api/recipes/samples/restore');
  click('Restore sample recipes');
  click('Add back missing samples');
  assert.equal(await alertText(), LIMIT);
  await settle();
  assert.equal(sent('POST', '/api/recipes/samples/restore'), 1);
});

test('an import that is refused says when to import again: the server forgets its keys after a day', async () => {
  await startWithList();
  refuse('POST', '/api/recipes/import');
  const file = new File([JSON.stringify([{ title: 'Pie' }])], 'backup.json', { type: 'application/json' });
  fireEvent.change(document.querySelector('input[name="importFile"]'), { target: { files: [file] } });
  await toastIs(
    `Imported 0 of 1 recipe. 1 not imported: ${LIMIT} To add the rest, keep this page open and import the same file again after the limit resets, but within 24 hours. Nothing is added twice.`
  );
  await settle();
  assert.equal(sent('POST', '/api/recipes/import'), 1);
});

// ---- The meal plan, the shopping list and sharing ----

for (const [view, path, heading] of [
  ['Meal plan', '/api/meal-plan', "Couldn't load your meal plan"],
  ['Shopping list', '/api/shopping-list', 'Could not load the shopping list.'],
]) {
  test(`${view}: a load that is refused says the limit, once`, async () => {
    await startWithList();
    refuse('GET', path);
    openView(view);
    const text = await alertText();
    assert.ok(text.includes(heading) && text.includes(LIMIT), text);
    await settle();
    assert.equal(sent('GET', path), 1);
  });
}

test('sharing says the limit, not "wait a minute", when checking, making a link and stopping', async () => {
  await startWithList();
  refuse('GET', '/api/recipes/r1/share');
  click('Soup');
  click('Share recipe');
  assert.equal(await alertText(), `We could not check whether this recipe is shared. ${LIMIT}`);
  await settle();
  assert.equal(sent('GET', '/api/recipes/r1/share'), 1);

  intercept = () => undefined;
  click('Check again');
  await screen.findByText('Sharing is off.');
  refuse('POST', '/api/recipes/r1/share');
  click('Create a link');
  assert.equal(await alertText(), `We could not make a link. ${LIMIT}`);

  intercept = (method, path) => (path.endsWith('/share') ? json(200, { shared: true }) : undefined);
  click('Close sharing');
  click('Share recipe');
  await screen.findByText(/This recipe already has a link/);
  intercept = (method, path) => {
    if (!path.endsWith('/share')) return undefined;
    return method === 'DELETE' ? usedUp() : json(200, { shared: true });
  };
  click('Stop sharing');
  assert.equal(await alertText(), `We could not turn sharing off. ${LIMIT}`);
  assert.equal(sent('DELETE', '/api/recipes/r1/share'), 1);
  assert.ok(screen.getByText(/This recipe already has a link/), 'the server still says that there is a link');
});
