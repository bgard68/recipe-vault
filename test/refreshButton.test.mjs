// The Refresh button, in the real App against a scripted API: it brings in what another device has
// added, changed and deleted, and what this tab is doing meanwhile wins.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';

const recipe = (id, title, fields = {}) => ({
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
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...fields,
});
const SOUP = recipe('r1', 'Soup');
const BREAD = recipe('r2', 'Bread');
const NEW_SOUP = recipe('r1', 'Onion soup');

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
/** Each entry is a recipe and its version. */
const list = (...entries) =>
  json(200, {
    storage: 'cosmos',
    recipes: entries.map(([r]) => r),
    etags: Object.fromEntries(entries.map(([r, version]) => [r.id, `"${version}"`])),
    continuationToken: null,
  });

const originalFetch = globalThis.fetch;
const originalError = console.error;
let restoreApi;
/** Requests waiting for the test's answer, oldest first. */
let pending;

beforeEach(() => {
  pending = [];
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = async () => json(200, { storage: 'cosmos' }); // The start-up health check.
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => null,
    retry: {
      fetch: (url, init) =>
        new Promise((resolve, reject) => {
          const ifMatch = new Headers(init.headers).get('If-Match');
          pending.push({ method: init.method ?? 'GET', url, ifMatch, resolve, reject, signal: init.signal });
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
const toast = () => document.querySelector('.toast').textContent;
const titles = () =>
  [...document.querySelectorAll('.recipe-grid h3')].map((heading) => heading.textContent.trim()).sort();
const dialogOpen = (name) => screen.queryByRole('dialog', { name }) !== null;

/** The app with soup and bread, both at version 1. */
async function start() {
  render(h(App));
  await answer(await nextRequest('GET'), list([SOUP, 'v1'], [BREAD, 'v1']));
  assert.deepEqual(titles(), ['Bread', 'Soup']);
}
/** Presses Refresh and returns its unanswered request. */
async function pressRefresh() {
  fireEvent.click(button('Refresh recipes'));
  return await nextRequest('GET');
}

test('it brings in new, changed and deleted recipes, with the versions a later change needs', async () => {
  await start();
  const read = await pressRefresh();
  assert.deepEqual(titles(), ['Bread', 'Soup'], 'the list stays on screen meanwhile');
  await answer(read, list([NEW_SOUP, 'v2'], [recipe('r3', 'Pie'), 'v7']));
  assert.deepEqual(titles(), ['Onion soup', 'Pie']);
  assert.equal(toast(), 'Your recipes are up to date.');

  for (const [title, version] of [['Onion soup', '"v2"'], ['Pie', '"v7"']]) {
    fireEvent.click(button(title));
    fireEvent.click(button('Toggle favorite'));
    const put = await nextRequest('PUT');
    assert.equal(put.ifMatch, version, title);
    await answer(put, json(500, { error: 'Down.' }));
    fireEvent.click(button('Close'));
  }
});

test('while it runs the button says so, keeps focus and ignores more presses, a held Enter key too', async () => {
  await start();
  const refresh = button('Refresh recipes');
  act(() => refresh.focus());
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  const read = await nextRequest('GET');
  const busy = button('Refreshing recipes…');
  assert.equal(busy.textContent, 'Refreshing…');
  assert.equal(busy.getAttribute('aria-disabled'), 'true');
  assert.equal(busy.disabled, false, 'a disabled button would lose the focus');
  assert.ok(document.activeElement === busy);
  assert.ok(screen.getByText('Refreshing your recipes…').getAttribute('role') === 'status');
  fireEvent.click(busy);
  assert.equal(pending.length, 0, 'one read for all four presses');
  await answer(read, list([SOUP, 'v1'], [BREAD, 'v1']));
  assert.equal(button('Refresh recipes').getAttribute('aria-disabled'), 'false');
  // The browser clicks on each repeat of a held Enter key, unless its keydown is prevented.
  assert.equal(fireEvent.keyDown(button('Refresh recipes'), { key: 'Enter', repeat: true }), false);
  assert.equal(fireEvent.keyDown(button('Refresh recipes'), { key: 'Enter' }), true);
});

test('nothing reads the list again by itself after a refresh', async () => {
  await start();
  await answer(await pressRefresh(), list([NEW_SOUP, 'v2']));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  assert.equal(pending.length, 0);
});

test('a failure is told and leaves the list and the session; the next refresh clears it', async () => {
  await start();
  const failures = [
    [(read) => answer(read, json(500, { error: 'Down.' })), 'Your recipes could not be refreshed. Down.'],
    [(read) => answer(read, json(401, { error: 'Unauthorized' })), /^Your recipes could not be refreshed\. Your sign-in could not be renewed\./],
  ];
  for (const [fail, text] of failures) {
    await fail(await pressRefresh());
    const told = screen.getByRole('alert').textContent;
    if (typeof text === 'string') assert.equal(told, text);
    else assert.match(told, text);
    assert.deepEqual(titles(), ['Bread', 'Soup']);
  }
  const read = await pressRefresh();
  assert.ok(screen.queryByRole('alert') === null, 'cleared when it is tried again');
  await answer(read, list([SOUP, 'v1'], [BREAD, 'v1']));
  assert.ok(screen.queryByRole('alert') === null);
});

test('a list that failed to load offers Try again, not Refresh', async () => {
  render(h(App));
  await answer(await nextRequest('GET'), json(500, { error: 'Down.' }));
  assert.ok(button('Try again'));
  assert.ok(screen.queryByRole('button', { name: 'Refresh recipes' }) === null);
});

test('a favorite still being saved is neither undone nor hidden, whatever the read says', async () => {
  // Read before the save, after it, and not at all: a recipe that moves between two pages is missed.
  const saved = { ...SOUP, favorite: true };
  for (const [name, answerOfRead] of [
    ['before', () => list([SOUP, 'v1'], [BREAD, 'v1'])],
    ['after', () => list([saved, 'v2'], [BREAD, 'v1'])],
    ['missed', () => list([BREAD, 'v1'])],
  ]) {
    await start();
    fireEvent.click(button('Soup'));
    fireEvent.click(button('Toggle favorite'));
    const put = await nextRequest('PUT');
    const read = await pressRefresh();
    await answer(read, answerOfRead());
    assert.ok(dialogOpen('Soup'), `${name}: the window is still open`);
    assert.equal(toast(), 'Your recipes are up to date.', `${name}: the user's own change is not "elsewhere"`);
    await answer(put, json(200, saved, { ETag: '"v2"' }));
    assert.deepEqual(titles(), ['Bread', 'Soup'], name);
    assert.match(document.querySelector('.hero-subtitle').textContent, /1 favorite$/, name);
    fireEvent.click(button('Toggle favorite'));
    assert.equal((await nextRequest('PUT')).ifMatch, '"v2"', name);
    cleanup();
    pending = [];
  }
});

test('a favorite saved while the refresh ran is not undone by an older read', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('Soup'));
  fireEvent.click(button('Toggle favorite'));
  await answer(await nextRequest('PUT'), json(200, { ...SOUP, favorite: true }, { ETag: '"v2"' }));
  await answer(read, list([SOUP, 'v1'], [BREAD, 'v1']));
  assert.match(document.querySelector('.hero-subtitle').textContent, /1 favorite$/);
  fireEvent.click(button('Toggle favorite'));
  assert.equal((await nextRequest('PUT')).ifMatch, '"v2"');
});

test('a delete under way or done meanwhile stays a delete', async () => {
  for (const readBeforeDelete of [true, false]) {
    await start();
    const read = await pressRefresh();
    fireEvent.click(button('Soup'));
    fireEvent.click(button('Delete Recipe'));
    fireEvent.click(button('Confirm Delete'));
    const deletion = await nextRequest('DELETE');
    if (readBeforeDelete) {
      // Deleted here first; the read still has the recipe.
      await answer(deletion, json(200, { deleted: true }));
      await answer(read, list([SOUP, 'v1'], [BREAD, 'v1']));
    } else {
      // The read no longer has it, but this tab has no answer to its own delete yet.
      await answer(read, list([BREAD, 'v1']));
      assert.equal(toast(), 'Your recipes are up to date.', 'not "deleted elsewhere"');
      assert.ok(dialogOpen('Soup'));
      await answer(deletion, json(200, { deleted: true }));
      assert.equal(toast(), 'Recipe deleted');
    }
    assert.deepEqual(titles(), ['Bread']);
    cleanup();
    pending = [];
  }
});

test('a new recipe saved while the refresh ran stays, with its version', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('New Recipe'));
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Pie' } });
  fireEvent.click(button(/^Create Recipe|^Save/));
  await answer(await nextRequest('POST'), json(201, recipe('r3', 'Pie'), { ETag: '"v1"' }));
  await answer(read, list([SOUP, 'v1'], [BREAD, 'v1']));
  assert.deepEqual(titles(), ['Bread', 'Pie', 'Soup']);
  fireEvent.click(button('Pie'));
  fireEvent.click(button('Toggle favorite'));
  assert.equal((await nextRequest('PUT')).ifMatch, '"v1"');
});

test('an open form keeps its text and its version, so its save still finds the conflict', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('Soup'));
  fireEvent.click(button('Edit Recipe'));
  const title = () => document.querySelector('input[name="title"]');
  fireEvent.change(title(), { target: { value: 'My soup' } });
  await answer(read, list([NEW_SOUP, 'v2'], [BREAD, 'v1']));
  assert.deepEqual(titles(), ['Bread', 'Onion soup']);
  assert.equal(title().value, 'My soup');
  fireEvent.click(button('Save Changes'));
  const put = await nextRequest('PUT');
  assert.equal(put.ifMatch, '"v1"', 'the version the form was opened on');
  await answer(put, json(412, { error: 'Changed.' }, { ETag: '"v2"' }));
  assert.ok(document.getElementById('save-conflict-title') !== null, 'the user is asked');
});

test('an open form stays when its recipe was deleted elsewhere', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('Soup'));
  fireEvent.click(button('Edit Recipe'));
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'My soup' } });
  await answer(read, list([BREAD, 'v1']));
  assert.deepEqual(titles(), ['Bread']);
  assert.equal(document.querySelector('input[name="title"]').value, 'My soup');
});

test('an open recipe window follows the list, so an edit from it is made on what it shows', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('Soup'));
  await answer(read, list([NEW_SOUP, 'v2'], [BREAD, 'v1']));
  assert.ok(dialogOpen('Onion soup'));
  assert.equal(toast(), 'This recipe was changed elsewhere. The latest version is shown now.');
  fireEvent.click(button('Edit Recipe'));
  assert.equal(document.querySelector('input[name="title"]').value, 'Onion soup');
  fireEvent.click(button('Save Changes'));
  assert.equal((await nextRequest('PUT')).ifMatch, '"v2"');
});

test('an open recipe window closes when the recipe was deleted elsewhere, and says why', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('Soup'));
  await answer(read, list([BREAD, 'v1']));
  assert.ok(!dialogOpen('Soup'));
  assert.equal(toast(), 'This recipe was deleted elsewhere.');
});

/** So many recipes that the list has more than one page, with soup among them, and soup's window open. */
async function startWithPages() {
  const others = Array.from({ length: 120 }, (_, i) => [recipe(`x${i}`, `Other ${i}`), 'v1']);
  render(h(App));
  await answer(await nextRequest('GET'), list([SOUP, 'v1'], ...others));
  fireEvent.click(button('Soup'));
  return others;
}
const settled = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const count = () => Number(document.querySelector('.hero-subtitle').textContent.match(/^\d+/)[0]);

test('a recipe that the pages missed is asked for by itself, and only a 404 takes it off the list', async () => {
  for (const [name, response, open, message] of [
    ['edited meanwhile', () => json(200, NEW_SOUP, { ETag: '"v2"' }), 'Onion soup', 'This recipe was changed elsewhere. The latest version is shown now.'],
    ['not known', () => json(500, { error: 'Down.' }), 'Soup', 'Some recipes could not be checked. Refresh again.'],
    ['deleted', () => json(404, { error: 'Not found.' }), null, 'This recipe was deleted elsewhere.'],
  ]) {
    const others = await startWithPages();
    await answer(await pressRefresh(), list(...others));
    const check = await nextRequest('GET');
    assert.match(check.url, /\/api\/recipes\/r1$/, name);
    assert.ok(dialogOpen('Soup'), `${name}: nothing is said to be deleted before the answer`);
    await answer(check, response());
    await settled();
    assert.equal(toast(), message, name);
    assert.equal(count(), open ? 121 : 120, name);
    if (open) {
      assert.ok(dialogOpen(open), name);
      fireEvent.click(button('Toggle favorite'));
      assert.equal((await nextRequest('PUT')).ifMatch, name === 'not known' ? '"v1"' : '"v2"', name);
    }
    cleanup();
    pending = [];
  }
});

test('no more than ten missing recipes are asked for; the others stay, and the next press goes on', async () => {
  const others = await startWithPages();
  const left = others.slice(12); // Soup and twelve others are missing.
  await answer(await pressRefresh(), list(...left));
  await waitFor(() => assert.equal(pending.length, 10));
  for (const check of pending.splice(0)) await answer(check, json(404, { error: 'Not found.' }));
  await settled();
  assert.equal(count(), left.length + 3);
  assert.equal(
    toast(),
    'This recipe was deleted elsewhere. Some recipes could not be checked. Refresh again.',
    'both: soup, whose window was open, is one of the ten'
  );
  await answer(await pressRefresh(), list(...left));
  await waitFor(() => assert.equal(pending.length, 3));
  for (const check of pending.splice(0)) await answer(check, json(404, { error: 'Not found.' }));
  await settled();
  assert.equal(count(), left.length);
  assert.equal(toast(), 'Your recipes are up to date.');
});

test('a read of less than one full page missed nothing: all that it lacks goes at once', async () => {
  const others = await startWithPages();
  fireEvent.click(button('Close'));
  await answer(await pressRefresh(), list(...others.slice(0, 5)));
  await settled();
  assert.equal(count(), 5);
  assert.equal(pending.length, 0, 'nothing is asked for by itself');
  assert.equal(toast(), 'Your recipes are up to date.');
});

test('for ten seconds after a refresh, more presses say "up to date" and read nothing', async (t) => {
  let now = 50_000;
  t.mock.method(performance, 'now', () => now);
  await start();
  const same = () => list([SOUP, 'v1'], [BREAD, 'v1']);
  await answer(await pressRefresh(), json(500, { error: 'Down.' }));
  await answer(await pressRefresh(), same()); // Not held back by the failure.
  now += 9_999;
  for (let i = 0; i < 10; i++) fireEvent.click(button('Refresh recipes'));
  await settled();
  assert.equal(pending.length, 0);
  assert.equal(toast(), 'Your recipes are up to date.');
  now += 1;
  await answer(await pressRefresh(), same());
});

test('signing out stops the read', async () => {
  await start();
  const read = await pressRefresh();
  fireEvent.click(button('Sign out'));
  await waitFor(() => assert.ok(screen.queryByRole('button', { name: 'New Recipe' }) === null));
  assert.equal(read.signal.aborted, true, 'it stops costing anything');
});
