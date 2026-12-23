// The real App with a meal plan that names recipes its list does not have: one added on another
// device since the list was loaded, one that is really gone, and a list that cannot be read. Also
// where focus goes when the control or recipe it was on disappears.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { STALE_AFTER_MS } from '../src/api/userDocumentStore.ts';
import { App } from '../src/App.tsx';
import { useMissingRecipes } from '../src/hooks/useMissingRecipes.ts';
import { addDays, dayOf } from '../src/utils/calendarDays.ts';

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const recipe = (id, title) => ({
  id,
  userId: 'local-dev-user',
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
  ingredients: [{ id: 'i', amount: '1', unit: 'cup', item: `${title} base` }],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});
const planned = (id, recipeId, title, days = 0) => ({
  id,
  date: addDays(dayOf(new Date()), days),
  recipeId,
  title,
  servings: 2,
});

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
const realNow = Date.now;
let restores;
/** What the API has. */
let recipes;
let plan;
let listRequests;
/** Answers a request in place of the API: (method, path) => Response | Promise | undefined. */
let intercept;

beforeEach(() => {
  recipes = [recipe('soup', 'Soup'), recipe('bread', 'Bread')];
  plan = [planned('m1', 'soup', 'Soup')];
  listRequests = 0;
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = async () => json(200, { storage: 'cosmos' });
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  const fetch = async (url, init) => {
    const { pathname } = new URL(url, 'http://localhost');
    const method = init.method ?? 'GET';
    if (method === 'GET' && pathname === '/api/recipes') listRequests += 1;
    const special = await intercept(method, pathname);
    if (special) return special;
    if (pathname === '/api/meal-plan') return json(200, { entries: plan }, { ETag: '"p"' });
    if (pathname === '/api/shopping-list') return json(200, { items: [] }, { ETag: '"none"' });
    if (method === 'DELETE') return json(200, { deleted: true });
    return json(200, { storage: 'cosmos', recipes, etags: {}, continuationToken: null });
  };
  const deps = { getToken: async () => null, retry: { fetch, sleep: async () => undefined, random: () => 0 } };
  restores = [replaceApiDependenciesForTests(deps), replaceKitchenDependenciesForTests(deps)];
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  Date.now = realNow;
  sessionStorage.clear();
});

const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const press = (name) => {
  button(name).focus();
  click(name);
};
const main = () => document.querySelector('main');
const openView = (name) => fireEvent.click(within(document.querySelector('nav[aria-label="Views"]')).getByText(name));
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

/** Opens the app, then stores what another device adds meanwhile. */
async function start(elsewhere = () => undefined) {
  render(h(App));
  await screen.findByRole('button', { name: 'Soup' });
  elsewhere();
}
function addElsewhere() {
  recipes = [...recipes, recipe('pie', 'Pie')];
  plan = [...plan, planned('m2', 'pie', 'Pie')];
}
/** Holds the list's answers until the returned function is called. */
function holdList() {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (_method, path) => (path === '/api/recipes' ? gate.then(() => undefined) : undefined);
  return () => act(async () => release());
}
async function openPlan() {
  openView('Meal plan');
  await screen.findByText('Today');
}

test('a recipe added and planned on another device is found, with one more read of the list', async () => {
  await start(addElsewhere);
  await openPlan();
  await screen.findByRole('button', { name: 'Pie' });
  assert.doesNotMatch(main().textContent, /deleted/);
  assert.equal(listRequests, 2);
  click('Add this week to the shopping list');
  click('Add');
  await waitFor(() =>
    assert.equal(document.querySelector('.toast').textContent, 'Added 2 ingredients from 2 recipes to your shopping list.')
  );
  openView('Recipes');
  assert.ok(button('Pie'));
});

test('until the list is read, the recipe is not called deleted, the rest stays, and the week cannot be added without it', async () => {
  await start(addElsewhere);
  const release = holdList();
  await openPlan();
  await settle();
  assert.match(main().textContent, /Pie/);
  assert.doesNotMatch(main().textContent, /deleted/);
  click('Add this week to the shopping list');
  const dialog = screen.getByRole('dialog');
  assert.equal(button('Add').disabled, true);
  assert.match(within(dialog).getByRole('status').textContent, /Checking for recipes added/);
  assert.ok(dialog.contains(document.activeElement), 'focus is in the dialog');
  openView('Recipes');
  assert.ok(button('Soup'), 'no skeletons in place of the recipes');
  openView('Meal plan');
  await release();
  await screen.findByRole('button', { name: 'Pie' });
  assert.equal(listRequests, 2);
});

test('recipes that are really gone are looked for once, over other weeks, other views and a plan read again', async () => {
  plan = [...plan, planned('g1', 'gone', 'Old pie'), planned('g2','gone-too', 'Old cake', 7)];
  await start();
  await openPlan();
  await screen.findByText('This recipe was deleted.');
  assert.equal(listRequests, 2);
  click(/^Next/);
  await screen.findByText('This recipe was deleted.');
  openView('Recipes');
  openView('Meal plan');
  await settle();
  Date.now = () => realNow() + STALE_AFTER_MS + 1;
  openView('Recipes');
  openView('Meal plan');
  await settle();
  assert.equal(listRequests, 2);

  // A recipe that is newly missing is looked for, once.
  Date.now = () => realNow() + 2 * (STALE_AFTER_MS + 1);
  addElsewhere();
  openView('Recipes');
  openView('Meal plan');
  await screen.findByRole('button', { name: 'Pie' });
  assert.equal(listRequests, 3);
});

test('nothing is read again while every planned recipe is on the list', async () => {
  await start();
  await openPlan();
  await settle();
  assert.equal(listRequests, 1);
});

test('when the list cannot be read, nothing is called deleted, and opening the plan again tries again', async () => {
  await start(addElsewhere);
  intercept = (_method, path) => (path === '/api/recipes' ? json(400, { error: 'Down.' }) : undefined);
  await openPlan();
  await screen.findByText('This recipe could not be loaded.');
  await settle();
  assert.equal(listRequests, 2, 'not again and again');
  assert.doesNotMatch(main().textContent, /deleted/);
  click('Add this week to the shopping list');
  assert.match(screen.getByRole('dialog').textContent, /Left out, because the recipe could not be loaded:Pie/);
  assert.equal(button('Add').disabled, false);
  click('Cancel');
  intercept = () => undefined;
  openView('Recipes');
  assert.ok(button('Soup'), 'the list is still there');
  openView('Meal plan');
  await screen.findByRole('button', { name: 'Pie' });
});

test('a delete that ends after its window was closed leaves focus on the main area', async () => {
  await start();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method) => (method === 'DELETE' ? gate.then(() => undefined) : undefined);
  press('Soup');
  press('Delete Recipe');
  press('Confirm Delete');
  press('Close');
  assert.ok(document.activeElement === button('Soup'), 'the recipe has focus again');
  await act(async () => release());
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Soup' }) === null, true));
  assert.ok(document.activeElement === main(), 'and is gone now');
});

test('"Clear Filters" in the empty list, which goes away with it, leaves focus on the recipes', async () => {
  await start();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search recipes' }), { target: { value: 'nothing like it' } });
  press('Clear Filters');
  assert.ok(button('Soup'));
  assert.ok(document.activeElement === screen.getByRole('region', { name: 'Recipes' }));
});

test('all recipes are deleted, but not the plan, during a look: its recipes are then called deleted', async () => {
  await start();
  plan = [...plan, planned('g1', 'gone', 'Old pie')];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => {
    if (method === 'DELETE') {
      recipes = [];
      return json(200, { deletedCount: 2, deletedParts: ['recipes'] });
    }
    return path === '/api/recipes' && listRequests === 2 ? gate.then(() => undefined) : undefined;
  };
  await openPlan();
  await waitFor(() => assert.equal(listRequests, 2));
  click('Account');
  click(/^Delete My Data/);
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('checkbox', { name: /^Recipes/ }));
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'DELETE' } });
  click('Delete recipes');
  await waitFor(() => assert.equal(screen.queryByRole('dialog') === null, true));
  await settle();
  // Only now does the look end, with nothing else left to render the plan again.
  await act(async () => release());
  await waitFor(() => assert.equal(screen.getAllByText('This recipe was deleted.').length, 2));
  assert.equal(listRequests, 3);
});

test('a reset forgets the answers and the look under way: the next account has its own recipes', async () => {
  const ends = [];
  const refresh = () => new Promise((resolve) => ends.push(resolve));
  const entries = [planned('g1', 'gone', 'Old pie')];
  const noRecipes = [];
  const { result } = renderHook(() => useMissingRecipes({ entries, recipes: noRecipes, shown: true, refresh }));
  const look = () => act(() => result.current.look(['gone']));
  const state = () => result.current.stateOf('gone');
  look();
  await act(async () => ends[0]('done'));
  assert.equal(state(), 'deleted');
  act(() => result.current.reset());
  assert.equal(state(), 'looking');

  look();
  act(() => result.current.reset());
  look();
  assert.equal(ends.length, 3, 'the next account does not wait for the earlier look');
  await act(async () => ends[1]('done'));
  assert.equal(state(), 'looking');
  await act(async () => ends[2]('failed'));
  assert.equal(state(), 'failed');
});
