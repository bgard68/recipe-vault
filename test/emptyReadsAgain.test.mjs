// "Delete all" in Recently deleted erases only what the owner was shown: the list is read again on the yes, and
// a recipe that was deleted on another device meanwhile is shown and asked about first.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement as h, StrictMode } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { RecentlyDeletedDialog } from '../src/components/RecentlyDeletedDialog.tsx';
import { startBackSteps } from '../src/utils/backSteps.ts';

const LIST = 'GET /api/deleted-recipes';
const EMPTY_ALL = 'DELETE /api/deleted-recipes';
const OFFLINE = 'The recipe service could not be reached. Check your connection.';
const CHANGED = 'Nothing is deleted yet. This list changed on another device.';

const entry = (n, title) => ({
  deletedId: `deleted-${n.toString(16).padStart(64, '0')}`,
  recipeId: `recipe-${n}`,
  title,
  deletedAt: new Date().toISOString(),
  daysLeft: 30,
});
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const realConsoleError = console.error;
let stored;
let requests;
/** Set to hold or replace an answer: (line) => Response | Promise | undefined. */
let intercept;
let putBackDependencies;
let stopBackSteps;

async function api(url, init = {}) {
  const line = `${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`;
  requests.push(line);
  const special = await intercept(line);
  if (special) return special;
  if (line === LIST) return json(200, { recipes: stored, full: false });
  stored = [];
  return new Response(null, { status: 204 });
}

beforeEach(() => {
  stored = [entry(1, 'Chili'), entry(2, 'Lemon Cake'), entry(3, 'Pot Roast')];
  requests = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  stopBackSteps = startBackSteps();
  setCurrentSession({ isAuthenticated: true, userId: 'one', provider: 'entra-external-id' });
  putBackDependencies = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch: api, sleep: async () => undefined, random: () => 0 },
  });
});
afterEach(() => {
  cleanup();
  putBackDependencies();
  stopBackSteps();
  console.error = realConsoleError;
  setCurrentSession(null);
  window.history.replaceState(null, '', '/');
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
const dialog = () => screen.getByRole('dialog', { name: 'Recently deleted' });
const titles = () => [...document.querySelectorAll('.rd-row h3')].map((heading) => heading.textContent);
const status = () => within(dialog()).getByRole('status').textContent;
const alertText = () => within(dialog()).queryByRole('alert')?.textContent ?? null;
const question = () => within(dialog()).queryByRole('group');
const removals = () => requests.filter((line) => line.startsWith('DELETE'));
async function press(name) {
  const pressed = within(dialog()).getByRole('button', { name });
  pressed.focus();
  fireEvent.click(pressed, { detail: 1 });
  await settle();
}
async function openAndAsk() {
  const noop = () => undefined;
  render(h(StrictMode, null, h(RecentlyDeletedDialog, { restore: async () => null, refreshRecipes: noop, onClose: noop })));
  await settle();
  await press('Delete all forever');
  assert.match(question().textContent, /^Delete all 3 recipes here forever\?/);
}

test('a recipe deleted elsewhere meanwhile is shown and asked about before anything is erased', async () => {
  await openAndAsk();
  stored = [entry(4, 'Soup'), ...stored];
  await press('Delete all');
  assert.deepEqual(removals(), []);
  assert.deepEqual(titles(), ['Soup', 'Chili', 'Lemon Cake', 'Pot Roast']);
  assert.match(question().textContent, /^Delete all 4 recipes here forever\?/);
  assert.ok(document.activeElement === question(), 'the focus is in the question, not on its red button');
  assert.equal(status(), CHANGED);
  await press('Delete all');
  assert.deepEqual(removals(), [EMPTY_ALL]);
  assert.equal(status(), 'Recently deleted is empty.');
});

test('the same number is not the same recipes', async () => {
  await openAndAsk();
  stored = [entry(4, 'Soup'), ...stored.slice(0, 2)];
  await press('Delete all');
  assert.deepEqual(removals(), []);
  assert.deepEqual(titles(), ['Soup', 'Chili', 'Lemon Cake']);
  assert.ok(question());
});

test('every yes reads again, so one more deleted after the second question is asked about too', async () => {
  await openAndAsk();
  stored = [entry(4, 'Soup'), ...stored];
  await press('Delete all');
  stored = [entry(5, 'Bread'), ...stored];
  await press('Delete all');
  assert.deepEqual(removals(), []);
  assert.match(question().textContent, /^Delete all 5 recipes here forever\?/);
});

test('with one new recipe alone there is no question for all, and nothing is erased', async () => {
  await openAndAsk();
  stored = [entry(4, 'Soup')];
  await press('Delete all');
  assert.deepEqual([removals(), titles(), question()], [[], ['Soup'], null]);
  assert.equal(status(), CHANGED);
});

test('with only fewer recipes it goes on', async () => {
  await openAndAsk();
  stored = stored.slice(1);
  await press('Delete all');
  assert.deepEqual(removals(), [EMPTY_ALL]);
  assert.equal(status(), 'Recently deleted is empty.');
});

test('with none left there is nothing to send', async () => {
  await openAndAsk();
  stored = [];
  await press('Delete all');
  assert.deepEqual(removals(), []);
  assert.equal(status(), 'Recently deleted is empty.');
});

test('when the list cannot be read again nothing is erased, and it says so', async () => {
  await openAndAsk();
  intercept = (line) => {
    if (line === LIST) throw new TypeError('fetch failed');
  };
  await press('Delete all');
  assert.deepEqual(removals(), []);
  assert.equal(titles().length, 3);
  assert.equal(alertText(), `Not deleted. This list could not be loaded. ${OFFLINE}`);
  const again = within(dialog()).getByRole('button', { name: 'Delete all forever' });
  assert.ok(document.activeElement === again);
});

test('a sign-out during that read erases nothing', async () => {
  await openAndAsk();
  let answer;
  intercept = (line) => (line === LIST ? new Promise((resolve) => (answer = resolve)) : undefined);
  await press('Delete all');
  assert.ok(answer, 'the list is being read');
  await act(async () => setCurrentSession(null));
  answer(json(200, { recipes: stored, full: false }));
  await settle();
  assert.deepEqual(removals(), []);
  assert.deepEqual([status(), alertText()], ['', null]);
});
