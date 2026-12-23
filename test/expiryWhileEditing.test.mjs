// The real App, over a fake MSAL client and a scripted API: a 401 on the meal plan or the shopping
// list, which the app reads by itself, must not close the recipe form with what is typed in it.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { getCurrentSession, setCurrentSession } from '../src/api/authSessionStore.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { EXPIRED_WHILE_EDITING_MESSAGE } from '../src/hooks/useExpiryWhileEditing.ts';
import { useKitchen } from '../src/hooks/useKitchen.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const EXPIRED = /^Your session expired\. Please sign in again\./;
const SOUP = {
  id: 'r1',
  userId: 'owner',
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

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
const realConfirm = window.confirm;
let restores;
let msal;
/** Answers for a document: (path) => Response | Promise. */
let answerDocument;
let answerSave;
let saves;

beforeEach(() => {
  answerDocument = (path) => json(200, path === '/api/meal-plan' ? { entries: [] } : { items: [] }, { ETag: '"none"' });
  answerSave = (input) => json(201, { ...SOUP, ...input, id: 'new' }, { ETag: '"v1"' });
  saves = 0;
  console.error = () => undefined; // The failures scripted here are logged by design.
  window.confirm = () => true;
  globalThis.fetch = async () => json(200, { storage: 'cosmos' });
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: () => undefined,
  });
  const fetch = async (url, init) => {
    const { pathname } = new URL(url, 'http://localhost');
    if (/meal-plan|shopping-list/.test(pathname)) return await answerDocument(pathname);
    if (init.method === 'POST') {
      saves += 1;
      return await answerSave(JSON.parse(init.body));
    }
    return json(200, { storage: 'cosmos', recipes: [SOUP], etags: {}, continuationToken: null });
  };
  const deps = { getToken: getApiBearerToken, retry: { fetch, sleep: async () => undefined, random: () => 0 } };
  restores = [
    replaceMsalClientForTests(msal.create),
    replaceApiDependenciesForTests(deps),
    replaceKitchenDependenciesForTests(deps),
  ];
});
afterEach(() => {
  cleanup();
  // The last replacement first: a test may add one of its own.
  for (const restore of restores.reverse()) restore();
  setCurrentSession(null);
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  window.confirm = realConfirm;
  sessionStorage.clear();
});

const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const toast = () => document.querySelector('.toast')?.textContent;
const title = () => document.querySelector('input[name="title"]');
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: 'Soup' });
}

/** A new recipe is being typed when both documents, asked for before that, are answered 401. */
async function expireBehindForm() {
  render(h(App));
  await signInAs(ALICE);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  answerDocument = () => gate.then(() => json(401, { error: 'Unauthorized' }));
  // The delete dialog reads both.
  click('Account');
  click(/^Delete My Data/);
  click('Close delete my data');
  click('New Recipe');
  fireEvent.change(title(), { target: { value: 'Grandma’s stew' } });
  await act(async () => release());
  await waitFor(() => assert.equal(toast(), EXPIRED_WHILE_EDITING_MESSAGE));
  await settle();
}

test('the form stays with what is typed, and one calm message says why', async () => {
  await expireBehindForm();
  assert.equal(title().value, 'Grandma’s stew');
  assert.equal(toast(), EXPIRED_WHILE_EDITING_MESSAGE, 'no message about a document in its place');
  assert.equal(getCurrentSession()?.displayName !== undefined, true, 'still signed in');
});

test('closing the form without saving then ends the session', async () => {
  await expireBehindForm();
  click('Cancel');
  await screen.findByText(EXPIRED);
  assert.equal(getCurrentSession(), null);
});

test('a save that is refused keeps the form; one that works keeps the session too', async () => {
  await expireBehindForm();
  answerSave = () => json(401, { error: 'Please sign in.' });
  click('Create Recipe');
  await screen.findByText('Please sign in.');
  assert.equal(title().value, 'Grandma’s stew');

  answerSave = (input) => json(201, { ...SOUP, ...input, id: 'new' }, { ETag: '"v1"' });
  click('Create Recipe');
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.equal(title() === null, true, 'the form closed');
  assert.equal(screen.queryByText(EXPIRED) === null, true);
  assert.equal(saves, 3, 'the first one was sent again with a renewed token');
});

test('the session does not end while the form is still saving', async () => {
  render(h(App));
  await signInAs(ALICE);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let save;
  answerDocument = () => gate.then(() => json(401, { error: 'Unauthorized' }));
  answerSave = (input) => new Promise((resolve) => (save = () => resolve(json(201, { ...SOUP, ...input, id: 'new' }))));
  click('Account');
  click(/^Delete My Data/);
  click('Close delete my data');
  click('New Recipe');
  fireEvent.change(title(), { target: { value: 'Stew' } });
  click('Create Recipe');
  await waitFor(() => assert.ok(save));
  await act(async () => release());
  await settle();
  assert.equal(title().value, 'Stew');
  await act(async () => save());
  await screen.findByRole('button', { name: 'Stew' });
  assert.equal(screen.queryByText(EXPIRED) === null, true);
});

test('signing out ends everything at once, and the next person gets none of it', async () => {
  await expireBehindForm();
  fireEvent.click(document.querySelector('header button[aria-label="Sign out"]'));
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ });
  assert.equal(getCurrentSession(), null);
  answerDocument = () => json(200, { entries: [], items: [] }, { ETag: '"none"' });
  await signInAs(BOB);
  await settle();
  assert.equal(title() === null, true, 'no form');
  assert.notEqual(toast(), EXPIRED_WHILE_EDITING_MESSAGE);
  click('New Recipe');
  assert.equal(title().value, '');
  click('Cancel');
  await settle();
  assert.equal(screen.queryByText(EXPIRED) === null, true, 'the earlier expiry does not end this session');
  assert.ok(screen.getByRole('button', { name: 'Soup' }));
});

/** useKitchen with the shopping list loaded and the form open, while the meal plan is being read. */
async function openKitchen() {
  const session = { userId: 'u1', storage: 'cosmos' };
  setCurrentSession(session);
  const told = [];
  const auth = { session, isDemo: false, captureSession: () => () => true, expireSession: () => told.push('EXPIRED') };
  let refusePlan;
  let finishSave;
  const fetch = async (url, init) => {
    const { pathname } = new URL(url, 'http://localhost');
    if (pathname === '/api/meal-plan') {
      return new Promise((resolve) => (refusePlan = () => resolve(json(401, { error: 'Unauthorized' }))));
    }
    if (init.method !== 'PUT') return json(200, { items: [] }, { ETag: '"none"' });
    return new Promise((resolve) => (finishSave = () => resolve(json(200, JSON.parse(init.body), { ETag: '"v1"' }))));
  };
  restores.push(
    replaceKitchenDependenciesForTests({
      getToken: async () => null,
      retry: { fetch, sleep: async () => undefined, random: () => 0 },
    })
  );
  const notify = (message) => told.push(message);
  const { result, rerender } = renderHook((props) => useKitchen({ auth, recipes: null, notify, ...props }), {
    initialProps: { view: 'shopping-list', formOpen: false },
  });
  await waitFor(() => assert.equal(result.current.shoppingList.status, 'ready'));
  rerender({ view: 'meal-plan', formOpen: true });
  await waitFor(() => assert.ok(refusePlan));
  const milk = { id: 'i1', amount: '1', unit: '', item: 'milk', checked: false, sources: [] };
  return {
    told,
    addMilk: () => act(() => result.current.shoppingList.update((l) => (l.items.length ? l : { items: [milk] }))),
    unsaved: () => result.current.shoppingList.saving,
    refusePlan: async () => {
      await act(async () => refusePlan());
      await waitFor(() => assert.equal(result.current.mealPlan.status, 'failed'));
    },
    saveList: async () => {
      act(() => void result.current.shoppingList.saveNow(1000));
      await waitFor(() => assert.ok(finishSave));
      await act(async () => finishSave());
      await waitFor(() => assert.equal(result.current.shoppingList.saving, false));
    },
    closeForm: () => rerender({ view: 'meal-plan', formOpen: false }),
  };
}

test('closing the form does not end the session while the other document has an unsaved change', async () => {
  const t = await openKitchen();
  await t.refusePlan();
  assert.deepEqual(t.told, [EXPIRED_WHILE_EDITING_MESSAGE]);
  t.addMilk();
  assert.equal(t.unsaved(), true);
  t.closeForm();
  await settle();
  assert.deepEqual(t.told, [EXPIRED_WHILE_EDITING_MESSAGE]);
});

test('a 401 while the other document has an unsaved change does not end the session later, once that is saved', async () => {
  const t = await openKitchen();
  t.addMilk();
  await t.refusePlan();
  await t.saveList();
  t.closeForm();
  await settle();
  assert.deepEqual(t.told, []);
});

test('without the form open, the same 401 still ends the session at once', async () => {
  render(h(App));
  await signInAs(ALICE);
  answerDocument = () => json(401, { error: 'Unauthorized' });
  click('Account');
  click(/^Delete My Data/);
  await screen.findByText(EXPIRED);
});
