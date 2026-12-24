// The way out while something waits for the Microsoft window that renews the sign-in: the real App over
// the installed MSAL, with only the network, the pop-ups and Microsoft's answers scripted
// (support/scriptedMicrosoft.mjs). What matters is what reaches the API, and when a window opens.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { App } from '../src/App.tsx';
import { authenticatedFetchJson } from '../src/api/authenticatedFetch.ts';
import { getApiBearerToken } from '../src/api/authEntra.ts';
import { getRenewalStep } from '../src/api/authRenewal.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';
import { wasRefused } from '../src/api/shareApi.ts';
import { isWorthRetrying, mayHaveBeenSaved } from '../src/utils/documentSaveErrors.ts';
import { ApiError, formSaveErrorMessage, SignInNotRenewedError } from '../src/utils/errors.ts';
import { importMessage } from '../src/utils/importMessage.ts';
import { json, scriptMicrosoft } from './support/scriptedMicrosoft.mjs';

const SIGN_IN = /Sign In \/ Create Account/;
const OPEN_AGAIN = 'Open the window again';
const NOT_SAVED =
  'Your sign-in was not renewed, so nothing was saved this time. What you typed is still here. Save it when you are ready.';
const NEW_MAYBE_SAVED =
  'Your sign-in was not renewed, so this recipe may or may not be saved. What you typed is still here. Save it again without changes: that cannot make a second copy.';
const MAYBE_SAVED =
  'Your sign-in was not renewed, so this recipe may or may not be saved. What you typed is still here. Press Save Changes again when you are ready.';
const NOT_DONE = 'Your sign-in was not renewed, so this did not finish. Try again when you are ready.';

const SOUP = {
  id: 'r1',
  userId: 'oid-alice',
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

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
/** The app's running 5-second timers. They end only by `fiveSecondsPass`, however slow the computer is. */
let fiveSecondTimers;
const realConsoleError = console.error;
const realConfirm = window.confirm;
let microsoft;
let logged;
let confirms;
/** Every request that changes something, as "POST /api/recipes"; `keys` has their idempotency keys. */
let writes;
let keys;

beforeEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  logged = [];
  confirms = 0;
  writes = [];
  keys = [];
  console.error = (...args) => logged.push(args.map(String).join(' '));
  window.confirm = () => {
    confirms += 1;
    return true;
  };
  fiveSecondTimers = new Set();
  globalThis.setTimeout = (run, ms, ...args) => {
    if (ms !== 5000) return realSetTimeout(run, ms, ...args);
    fiveSecondTimers.add(run);
    return run;
  };
  globalThis.clearTimeout = (timer) => fiveSecondTimers.delete(timer) || realClearTimeout(timer);
  microsoft = scriptMicrosoft();
  microsoft.api = (url, init = {}) => {
    const { pathname } = new URL(url, 'http://localhost');
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    if (pathname.endsWith('/health')) return json({ storage: 'cosmos' });
    if (headers.get('Authorization') !== 'Bearer access-alice') return json({ error: 'Please sign in.' }, 401);
    if (method !== 'GET') {
      writes.push(`${method} ${pathname}`);
      keys.push(headers.get('Idempotency-Key'));
    }
    if (pathname.endsWith('/share')) {
      return method === 'GET' ? json({ shared: false }) : json({ token: 'A'.repeat(43) }, 201);
    }
    if (/meal-plan|shopping-list/.test(pathname)) {
      const body = pathname.includes('meal-plan') ? { entries: [] } : { items: [] };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', ETag: '"none"' } });
    }
    if (method === 'POST') return json({ ...SOUP, ...JSON.parse(init.body), id: 'new' }, 201);
    return json({ recipes: [SOUP], storage: 'cosmos', etags: { r1: '"v1"' }, continuationToken: null });
  };
  render(h(App));
  await signInAs('alice');
});
afterEach(() => {
  cleanup();
  microsoft.restore();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  console.error = realConsoleError;
  window.confirm = realConfirm;
});

const settle = (ms = 60) => act(() => new Promise((resolve) => realSetTimeout(resolve, ms)));
const click = async (name) => fireEvent.click(await screen.findByRole('button', { name }));
const title = () => document.querySelector('input[name="title"]');
const dialog = () => screen.queryByRole('alertdialog', { name: 'Renew your sign-in' });
const fiveSecondsPass = () =>
  act(async () => {
    const timers = [...fiveSecondTimers];
    fiveSecondTimers.clear();
    for (const run of timers) run();
  });

/** The window has had its 5 seconds, so the way out is shown. */
async function stalled() {
  await fiveSecondsPass();
  await screen.findByText(/^Sign in again in the Microsoft window or tab to go on\./);
}

async function signInAs(name) {
  const number = microsoft.popups.length + 1;
  await click(SIGN_IN);
  const popup = await microsoft.popup(number);
  await act(() => microsoft.finish(popup, name));
  await screen.findByRole('button', { name: 'Soup' });
}

/** From now on only a Microsoft window can renew the sign-in, and the next request needs that. */
function needWindow() {
  const key = Object.keys({ ...sessionStorage }).find((k) => k.includes('|accesstoken|'));
  assert.ok(key, 'an access token is stored');
  const token = JSON.parse(sessionStorage.getItem(key));
  sessionStorage.setItem(key, JSON.stringify({ ...token, expiresOn: '1000', extendedExpiresOn: '1000' }));
  microsoft.renew = () => json({ error: 'interaction_required', error_description: 'test' }, 400);
}

/** A new recipe is typed and saved, and the save waits for window number 2. */
async function saveIntoWindow() {
  await click('New Recipe');
  fireEvent.change(title(), { target: { value: 'Grandma’s stew' } });
  needWindow();
  await click('Create Recipe');
  return await microsoft.popup(2);
}

test('a save that waits for a closed window gives the form back with its text, and nothing is sent', async () => {
  await saveIntoWindow();
  assert.equal(dialog() === null, true, 'not before the window had its time');
  await stalled();
  assert.equal(screen.getByRole('button', { name: 'Saving...' }).disabled, true, 'the form is waiting below');
  assert.equal(dialog().contains(document.activeElement), true);

  await click('Go back');
  await screen.findByText(NOT_SAVED);
  assert.equal(dialog() === null, true);
  assert.equal(title().value, 'Grandma’s stew');
  assert.equal(screen.getByRole('button', { name: 'Create Recipe' }).disabled, false);
  assert.equal(getCurrentSession().userId, 'oid-alice', 'still signed in');
  assert.deepEqual(writes, []);

  // Pressing Save again opens a new window at once, although MSAL still waits for the first one.
  await click('Create Recipe');
  const popup = await microsoft.popup(3);
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.deepEqual(writes, ['POST /api/recipes'], 'saved once');
  assert.ok(keys[0]);
  assert.equal(title() === null, true, 'the form closed');
});

test('opening the window again lets the same save go on, once', async () => {
  await saveIntoWindow();
  await stalled();
  await click(OPEN_AGAIN);
  await screen.findByText(/^Opening a new Microsoft window\. Use that one/);
  await click(OPEN_AGAIN);
  const popup = await microsoft.popup(3);
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.equal(microsoft.popups.length, 3, 'a second press opened no further window');
  assert.deepEqual(writes, ['POST /api/recipes']);
  assert.equal(dialog() === null, true);
});

test('a window finished in time shows no dialog', async () => {
  const popup = await saveIntoWindow();
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await fiveSecondsPass();
  await settle();
  assert.equal(dialog() === null, true);
  assert.deepEqual(writes, ['POST /api/recipes']);
});

test('Escape goes back and does not close the form below, or ask about it', async () => {
  await saveIntoWindow();
  await stalled();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await screen.findByText(NOT_SAVED);
  assert.equal(title().value, 'Grandma’s stew');
  assert.equal(confirms, 0);
});

test('Escape closes only this dialog, not an open recipe that is not locked', async () => {
  await click('Soup');
  await screen.findByRole('dialog', { name: 'Soup' });
  needWindow();
  await click('Toggle favorite');
  await microsoft.popup(2);
  await stalled();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await settle();
  assert.equal(dialog() === null, true);
  assert.ok(screen.getByRole('dialog', { name: 'Soup' }));
  assert.deepEqual(writes, []);
});

test('the given-up window finished late saves nothing; the next save needs no window', async () => {
  const popup = await saveIntoWindow();
  await stalled();
  await click('Go back');
  await screen.findByText(NOT_SAVED);
  await act(() => microsoft.finish(popup, 'alice'));
  await settle();
  assert.deepEqual(writes, [], 'nothing behind the user’s back');
  assert.equal(title().value, 'Grandma’s stew');

  await click('Create Recipe');
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.deepEqual(writes, ['POST /api/recipes']);
  assert.equal(microsoft.popups.length, 2);
});

test('the given-up window finished late by somebody else signs nobody in and is not stored', async () => {
  const popup = await saveIntoWindow();
  await stalled();
  await click('Go back');
  await screen.findByText(NOT_SAVED);
  await act(() => microsoft.finish(popup, 'bob'));
  await settle();
  assert.equal(JSON.stringify({ ...sessionStorage }).toLowerCase().includes('bob'), false);
  assert.equal(getCurrentSession().userId, 'oid-alice');
  assert.deepEqual(writes, []);
  assert.equal(/bob/i.test(logged.join('\n')), false, 'the log names nobody');
});

test('of three windows only the last one counts', async () => {
  await saveIntoWindow();
  await stalled();
  await click(OPEN_AGAIN);
  const second = await microsoft.popup(3);
  await stalled();
  await click(OPEN_AGAIN);
  const third = await microsoft.popup(4);
  // MSAL itself still accepts this one (signInAgainMsal.test.mjs).
  await act(() => microsoft.finish(second, 'bob'));
  await settle();
  assert.equal(JSON.stringify({ ...sessionStorage }).toLowerCase().includes('bob'), false);
  assert.deepEqual(writes, []);
  await act(() => microsoft.finish(third, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.deepEqual(writes, ['POST /api/recipes']);
});

test('a sign-out in another tab ends the wait, and the late window leaves nothing stored', async () => {
  const popup = await saveIntoWindow();
  await stalled();
  const channel = new BroadcastChannel('recipe-vault.sign-out');
  channel.postMessage(sessionStorage.getItem('recipe-vault.sign-in-id.v1'));
  await screen.findByText(/^You signed out in another tab/);
  assert.equal(getRenewalStep(), 'idle', 'the sign-out itself ends the wait');
  await act(() => microsoft.finish(popup, 'alice'));
  await settle();
  assert.equal(/access-|refresh-|homeaccountid/i.test(JSON.stringify({ ...sessionStorage })), false);
  assert.equal(getCurrentSession(), null);
  assert.deepEqual(writes, []);

  await signInAs('alice');
  await fiveSecondsPass();
  await settle();
  assert.equal(dialog() === null, true, 'the next session starts without it');
  assert.equal(title() === null, true);
});

test('requests that need a window at the same time share one, and one press gives them all up', async () => {
  needWindow();
  const outcomes = Promise.all([1, 2, 3].map(() => getApiBearerToken().catch((err) => err.name)));
  await microsoft.popup(2);
  await stalled();
  assert.equal(microsoft.popups.length, 2);
  await click('Go back');
  assert.deepEqual(await outcomes, Array(3).fill('SignInNotRenewedError'));
});

test('going back opens no window for what the app does next by itself, only for what the user does', async () => {
  // The delete is followed by a new read of the list and of both documents.
  await click('Account');
  await click(/^Delete My Data/);
  await settle();
  const window = within(screen.getByRole('dialog', { name: 'Delete my data' }));
  for (const box of window.getAllByRole('checkbox')) if (!box.checked) fireEvent.click(box);
  fireEvent.change(document.querySelector('input[name="confirmDeleteAll"]'), { target: { value: 'DELETE' } });
  needWindow();
  fireEvent.submit(document.querySelector('input[name="confirmDeleteAll"]').form);
  await microsoft.popup(2);
  await stalled();
  await click('Go back');
  await settle(200);
  await fiveSecondsPass();
  assert.ok(window.getByRole('alert').textContent.includes(NOT_DONE));
  assert.equal(microsoft.popups.length, 2);
  assert.equal(dialog() === null, true);
  assert.deepEqual(writes, []);

  await click('Close delete my data');
  await click(/Try again/i);
  await microsoft.popup(3);
});

test('sharing says why it stopped, and that sharing is still off', async () => {
  await click('Soup');
  await click('More actions');
  fireEvent.click(await screen.findByRole('menuitem', { name: /Share/ }));
  await screen.findByRole('button', { name: 'Create a link' });
  needWindow();
  await click('Create a link');
  await microsoft.popup(2);
  await stalled();
  await click('Go back');
  await screen.findByText(new RegExp(`We could not make a link\\. ${NOT_DONE}`));
  await screen.findByRole('button', { name: 'Create a link' });
  assert.equal(microsoft.popups.length, 2);
  assert.deepEqual(writes, []);
});

test('an edit that may have been saved says so, and Save again repeats it on the same recipe and version', async () => {
  await click('Soup');
  await click('Edit Recipe');
  fireEvent.change(title(), { target: { value: 'Pea soup' } });
  const puts = [];
  const answers = [() => json({ error: 'busy' }, 503), () => json({ error: 'expired' }, 401)];
  const api = microsoft.api;
  microsoft.api = (url, init = {}) => {
    if (init.method !== 'PUT') return api(url, init);
    puts.push({ path: new URL(url, 'http://localhost').pathname, ifMatch: new Headers(init.headers).get('If-Match'), body: init.body });
    return (answers.shift() ?? (() => json({ ...SOUP, title: 'Pea soup' })))();
  };
  microsoft.renew = () => json({ error: 'interaction_required', error_description: 'test' }, 400);
  await click('Save Changes');
  await act(() => new Promise((resolve) => realSetTimeout(resolve, 1000)));
  const popup = await microsoft.popup(2);
  await stalled();
  await click('Go back');
  await screen.findByText(MAYBE_SAVED);
  assert.equal(title().value, 'Pea soup');

  await act(() => microsoft.finish(popup, 'alice'));
  await click('Save Changes');
  await screen.findByRole('button', { name: 'Pea soup' });
  assert.equal(puts.length, 3);
  assert.deepEqual(puts[0].ifMatch, '"v1"');
  assert.equal(puts[0].path, '/api/recipes/r1');
  for (const put of puts) assert.deepEqual(put, puts[0]);
});

test('a new recipe that may have been saved says so, and an unchanged Save sends the same key', async () => {
  await click('New Recipe');
  fireEvent.change(title(), { target: { value: 'Stew' } });
  // Lines still in this box become ingredient rows at the first Save, which must not count as a change.
  await click('Quick paste list');
  fireEvent.change(document.querySelector('textarea[name="bulkIngredients"]'), { target: { value: '2 cups flour\n1 egg' } });
  const posts = [];
  const answers = [() => json({ error: 'busy' }, 503), () => json({ error: 'expired' }, 401)];
  const api = microsoft.api;
  microsoft.api = (url, init = {}) => {
    if (init.method !== 'POST') return api(url, init);
    posts.push({ key: new Headers(init.headers).get('Idempotency-Key'), body: init.body });
    return answers.shift()?.() ?? api(url, init);
  };
  microsoft.renew = () => json({ error: 'interaction_required', error_description: 'test' }, 400);
  await click('Create Recipe');
  await act(() => new Promise((resolve) => realSetTimeout(resolve, 1000)));
  const popup = await microsoft.popup(2);
  await stalled();
  await click('Go back');
  await screen.findByText(NEW_MAYBE_SAVED);
  assert.equal(title().value, 'Stew');

  await act(() => microsoft.finish(popup, 'alice'));
  await click('Create Recipe');
  await screen.findByRole('button', { name: 'Stew' });
  assert.equal(posts.length, 3);
  assert.ok(posts[0].key);
  assert.equal(JSON.parse(posts[0].body).ingredients.length, 2);
  for (const post of posts) assert.deepEqual(post, posts[0]);
});

test('going back puts the focus on the button that started it, once that can be pressed again', async () => {
  await saveIntoWindow();
  // As browsers do, and the page of these tests does not: a disabled button loses the focus.
  act(() => document.activeElement.blur());
  await stalled();
  assert.equal(dialog().contains(document.activeElement), true);
  await click('Go back');
  await screen.findByText(NOT_SAVED);
  await waitFor(() => assert.equal(document.activeElement.textContent, 'Create Recipe'));
});

test('Enter held on "Go back" does not go on to press Save, and works again once released', async () => {
  await saveIntoWindow();
  act(() => document.activeElement.blur());
  await stalled();
  // The page of these tests does not turn Enter into a click, so that is done here. fireEvent returns
  // false when the key press was prevented, and then a browser does not press the button.
  const back = screen.getByRole('button', { name: 'Go back' });
  assert.equal(fireEvent.keyDown(back, { key: 'Enter' }), true);
  fireEvent.click(back);
  await screen.findByText(NOT_SAVED);
  const save = screen.getByRole('button', { name: 'Create Recipe' });
  await waitFor(() => assert.equal(document.activeElement === save, true));
  assert.equal(fireEvent.keyDown(save, { key: 'Enter', repeat: true }), false);
  assert.equal(fireEvent.keyDown(save, { key: 'Enter', repeat: true }), false);
  fireEvent.keyUp(save, { key: 'Enter' });
  assert.equal(fireEvent.keyDown(save, { key: 'Enter' }), true);
  assert.equal(fireEvent.keyDown(save, { key: 'Enter', repeat: true }), true, 'a later press is left alone');
});

test('Escape held on the dialog does not go on to close the recipe underneath', async () => {
  await click('Soup');
  needWindow();
  await click('Toggle favorite');
  await microsoft.popup(2);
  await stalled();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await settle();
  fireEvent.keyDown(document.body, { key: 'Escape', repeat: true });
  await settle();
  assert.ok(screen.getByRole('dialog', { name: 'Soup' }));
  // A new press counts, also when the page never saw the first one being released.
  fireEvent.keyDown(document.body, { key: 'Escape' });
  await settle();
  assert.equal(screen.queryByRole('dialog', { name: 'Soup' }) === null, true);
});

test("the browser's Back goes back too, and only from this dialog; a key held meanwhile waits for a new press", async () => {
  const depth = () => window.history.state?.backSteps;
  const back = () => act(async () => window.history.back());
  await saveIntoWindow();
  act(() => document.activeElement.blur());
  await settle();
  assert.equal(depth(), 1, 'the form');
  await stalled();
  await settle();
  assert.equal(depth(), 2, 'the dialog on top of it');

  await back();
  await screen.findByText(NOT_SAVED);
  await settle();
  assert.equal(dialog() === null, true);
  assert.equal(title().value, 'Grandma’s stew');
  assert.equal(confirms, 0, 'the form was not asked to close');
  assert.equal(depth(), 1);
  assert.equal(microsoft.popups.length, 2);
  assert.deepEqual(writes, []);
  const save = screen.getByRole('button', { name: 'Create Recipe' });
  await waitFor(() => assert.equal(document.activeElement === save, true));
  assert.equal(fireEvent.keyDown(save, { key: 'Enter', repeat: true }), false);
  assert.equal(fireEvent.keyDown(save, { key: 'Enter' }), true);

  await back();
  await settle();
  assert.equal(confirms, 1, 'the next Back is for the form');
  assert.equal(title() === null, true);
  assert.equal(depth(), 0);
});

test('Escape on the dialog takes its history entry with it, and the form keeps its own', async () => {
  await saveIntoWindow();
  await stalled();
  await settle();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await screen.findByText(NOT_SAVED);
  fireEvent.keyDown(document.body, { key: 'Escape', repeat: true });
  await settle();
  assert.equal(window.history.state?.backSteps, 1);
  assert.equal(title().value, 'Grandma’s stew');
  assert.equal(confirms, 0);
});

test('going back leaves a focus alone that the user has moved meanwhile', async () => {
  await saveIntoWindow();
  act(() => title().focus());
  await stalled();
  await click('Go back');
  await screen.findByText(NOT_SAVED);
  await settle();
  assert.equal(document.activeElement === title(), true);
});

const BLOCKED = /^You need to sign in again to go on, but your browser did not open the Microsoft window\./;
const OPEN = 'Open the window';

/** From now on the browser blocks every window. Returns how many were asked for since. */
function blockWindows() {
  let asked = 0;
  microsoft.onOpen = () => {
    asked += 1;
    return false;
  };
  return () => asked;
}

/** As saveIntoWindow, but the browser blocks the window. */
async function saveIntoBlockedWindow() {
  const asked = blockWindows();
  await click('New Recipe');
  fireEvent.change(title(), { target: { value: 'Grandma’s stew' } });
  needWindow();
  await click('Create Recipe');
  return asked;
}

/** Undoes what needWindow did to the stored access token: MSAL hands it out again without asking anybody. */
function storeUnexpiredToken() {
  const key = Object.keys({ ...sessionStorage }).find((k) => k.includes('|accesstoken|'));
  const expiresOn = String(Math.floor(Date.now() / 1000) + 3600);
  const token = { ...JSON.parse(sessionStorage.getItem(key)), expiresOn, extendedExpiresOn: expiresOn };
  sessionStorage.setItem(key, JSON.stringify(token));
}

/** A request the app makes by itself, long after anything the user did. Its outcome is told by `outcome()`. */
async function requestByItself(forceRefresh = false) {
  await settle(600);
  let outcome = 'waits for the user';
  // Not awaited, because with the dialog up it waits for a press.
  void getApiBearerToken(forceRefresh)
    .catch((err) => err.name)
    .then((result) => (outcome = result));
  await settle(300);
  return () => outcome;
}

test('a save whose window is blocked asks for a click, and that click lets the same save go on, once', async () => {
  const asked = await saveIntoBlockedWindow();
  await screen.findByText(BLOCKED);
  assert.equal(dialog().contains(document.activeElement), true);
  assert.equal(asked(), 1);
  assert.deepEqual(writes, [], 'nothing was sent without a sign-in');
  await fiveSecondsPass();
  assert.ok(screen.getByText(BLOCKED), 'it does not turn into the text for a window that opened');

  microsoft.onOpen = () => true;
  await click(OPEN);
  await screen.findByText(/^Opening the Microsoft window\. Sign in there to go on\.$/);
  await click(OPEN);
  const popup = await microsoft.popup(2);
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.equal(microsoft.popups.length, 2, 'a second press opened no further window');
  assert.deepEqual(writes, ['POST /api/recipes']);
  assert.equal(dialog() === null, true);
});

test('a window blocked again after the click keeps the dialog, and going back keeps the text', async () => {
  const asked = await saveIntoBlockedWindow();
  await screen.findByText(BLOCKED);
  await click(OPEN);
  await waitFor(() => assert.equal(asked(), 2));
  await screen.findByText(BLOCKED);
  assert.equal(screen.getByRole('button', { name: OPEN }).getAttribute('aria-disabled'), 'false');

  await click('Go back');
  await screen.findByText(NOT_SAVED);
  assert.equal(dialog() === null, true);
  assert.equal(title().value, 'Grandma’s stew');
  assert.equal(getCurrentSession().userId, 'oid-alice', 'still signed in');
  assert.deepEqual(writes, []);

  await click('Create Recipe');
  await screen.findByText(BLOCKED);
  assert.equal(asked(), 3, 'pressing Save again asks again');
});

test('a window that opened and one blocked after it: the click on the dialog still opens the next', async () => {
  await saveIntoWindow();
  await stalled();
  blockWindows();
  await click(OPEN_AGAIN);
  await screen.findByText(BLOCKED);
  microsoft.onOpen = () => true;
  await click(OPEN);
  const popup = await microsoft.popup(3);
  await stalled();
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.deepEqual(writes, ['POST /api/recipes']);
});

test("no answer in MSAL's hidden frame asks for the window too, blocked or not", async () => {
  const asked = await saveIntoBlockedWindow();
  await screen.findByText(BLOCKED);
  await click('Go back');
  await screen.findByText(NOT_SAVED);
  // A refused refresh token sends MSAL to its hidden frame, which nothing answers here.
  microsoft.renew = () => json({ error: 'invalid_grant', error_description: 'test' }, 400);
  await click('Create Recipe');
  await screen.findByText(BLOCKED);
  assert.equal(asked(), 2);
  await click('Go back');
  await screen.findByText(NOT_SAVED);

  microsoft.onOpen = () => true;
  await click('Create Recipe');
  const popup = await microsoft.popup(2);
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Grandma’s stew' });
  await settle();
  assert.deepEqual(writes, ['POST /api/recipes']);
});

test('a network failure of the renewal asks for no window', async () => {
  needWindow();
  microsoft.renew = () => {
    throw new TypeError('Failed to fetch');
  };
  const asked = blockWindows();
  assert.equal(await getApiBearerToken(), null);
  assert.equal(asked(), 0);
  assert.equal(getRenewalStep(), 'idle');
});

test('requests that share a blocked window go on together, or end with the session', async () => {
  needWindow();
  const asked = blockWindows();
  const three = () => Promise.all([1, 2, 3].map(() => getApiBearerToken().catch((err) => err.name)));
  const first = three();
  await screen.findByText(BLOCKED);
  await settle();
  assert.equal(asked(), 1);
  microsoft.onOpen = () => true;
  await click(OPEN);
  const popup = await microsoft.popup(2);
  await act(() => microsoft.finish(popup, 'alice'));
  assert.deepEqual(await first, Array(3).fill('access-alice'));

  needWindow();
  blockWindows();
  const second = three();
  await screen.findByText(BLOCKED);
  const channel = new BroadcastChannel('recipe-vault.sign-out');
  channel.postMessage(sessionStorage.getItem('recipe-vault.sign-in-id.v1'));
  await screen.findByText(/^You signed out in another tab/);
  assert.deepEqual(await second, Array(3).fill('SessionChangedError'));
  assert.equal(dialog() === null, true);
});

test('after going back, what the app asks for by itself does not bring the dialog back', async () => {
  needWindow();
  const asked = blockWindows();
  const first = await requestByItself();
  await screen.findByText(BLOCKED);
  await click('Go back');
  await settle();
  assert.equal(first(), 'SignInNotRenewedError');
  // The user goes on with something else, which needs no sign-in.
  fireEvent.click(document.body);
  fireEvent.keyDown(document.body, { key: 'a' });
  assert.equal((await requestByItself())(), 'SignInNotRenewedError');
  assert.equal(asked(), 1);
  assert.equal(dialog() === null, true);

  fireEvent.click(document.body);
  const clicked = getApiBearerToken();
  await screen.findByText(BLOCKED);
  microsoft.onOpen = () => true;
  await click(OPEN);
  const popup = await microsoft.popup(2);
  await act(() => microsoft.finish(popup, 'alice'));
  assert.equal(await clicked, 'access-alice');

  // That renewal worked, so the next time one is needed is news again.
  needWindow();
  blockWindows();
  const later = await requestByItself();
  await screen.findByText(BLOCKED);
  await click('Go back');
  await settle();
  assert.equal(later(), 'SignInNotRenewedError');
});

test('after going back, a renewal that works without a window makes the next one news again', async () => {
  const renew = microsoft.renew;
  needWindow();
  const asked = blockWindows();
  await requestByItself();
  await screen.findByText(BLOCKED);
  await click('Go back');

  microsoft.renew = renew;
  assert.equal((await requestByItself())(), 'access-alice');
  needWindow();
  await requestByItself();
  await screen.findByText(BLOCKED);
  assert.equal(asked(), 2);
  await click('Go back');

  // A token that is only read from the storage renewed nothing.
  microsoft.renew = renew;
  assert.equal((await requestByItself())(), 'access-alice');
  needWindow();
  await requestByItself();
  await screen.findByText(BLOCKED);
  await click('Go back');
  storeUnexpiredToken();
  assert.equal((await requestByItself())(), 'access-alice');
  assert.equal((await requestByItself(true))(), 'SignInNotRenewedError');
  assert.equal(asked(), 3);
  assert.equal(dialog() === null, true);
});

test('after going back, choosing a file to import asks for the window, however long the file takes to read', async () => {
  needWindow();
  const asked = blockWindows();
  const file = new File([JSON.stringify([{ title: 'Stew' }])], 'backup.json', { type: 'application/json' });
  const read = file.text.bind(file);
  file.text = () => new Promise((resolve) => realSetTimeout(resolve, 700)).then(read);
  const importIt = () =>
    fireEvent.change(document.querySelector('input[name="importFile"]'), { target: { files: [file] } });
  importIt();
  await screen.findByText(BLOCKED);
  await click('Go back');
  await settle(600);
  const api = microsoft.api;
  microsoft.api = (url, init = {}) => {
    const answer = api(url, init);
    if (init.method !== 'POST' || answer.status !== 201) return answer;
    return json({ importedCount: 1, recipes: [{ ...SOUP, id: 'new', title: 'Stew' }], etags: {} }, 201);
  };

  // No click here: the file picker is the browser's own, and the page sees only the chosen file.
  importIt();
  await screen.findByText(BLOCKED, {}, { timeout: 3000 });
  assert.equal(asked(), 2);
  microsoft.onOpen = () => true;
  await click(OPEN);
  const popup = await microsoft.popup(2);
  await act(() => microsoft.finish(popup, 'alice'));
  await screen.findByRole('button', { name: 'Stew' });
  assert.deepEqual(writes, ['POST /api/recipes/import']);
});

test('after going back, the save that follows a tick on the shopping list does not bring the dialog back', async () => {
  const api = microsoft.api;
  const items = ['milk', 'eggs'].map((item) => ({ id: item, amount: '', unit: '', item, checked: false, sources: [] }));
  microsoft.api = (url, init = {}) =>
    url.includes('shopping-list') && (init.method ?? 'GET') === 'GET'
      ? new Response(JSON.stringify({ items }), { headers: { 'Content-Type': 'application/json', ETag: '"v1"' } })
      : api(url, init);
  await click('Shopping list');
  const tick = async (name) => fireEvent.click(await screen.findByRole('checkbox', { name }));
  await screen.findByRole('checkbox', { name: 'milk' });
  needWindow();
  const asked = blockWindows();
  await tick('milk');
  await screen.findByText(BLOCKED, {}, { timeout: 3000 });
  await click('Go back');
  await settle();
  const failures = () => logged.filter((line) => line.includes('Save the shopping list')).length;
  assert.equal(failures(), 1);
  await tick('eggs');
  await settle(1500);
  assert.equal(failures(), 2, 'the second save was tried');
  assert.equal(asked(), 1);
  assert.equal(dialog() === null, true);
  assert.deepEqual(writes, []);
});

test('after going back, a save whose stored token the API refuses late still asks for the window', async () => {
  needWindow();
  const asked = blockWindows();
  await requestByItself();
  await screen.findByText(BLOCKED);
  await click('Go back');
  // The stored token looks good here, and only the API knows that it is not.
  storeUnexpiredToken();
  const api = microsoft.api;
  microsoft.api = async (url, init = {}) => {
    if (init.method !== 'POST') return api(url, init);
    await new Promise((resolve) => realSetTimeout(resolve, 700));
    return json({ error: 'expired' }, 401);
  };
  await click('New Recipe');
  fireEvent.change(title(), { target: { value: 'Stew' } });
  for (const total of [2, 3]) {
    await click('Create Recipe');
    await screen.findByText(BLOCKED, {}, { timeout: 3000 });
    assert.equal(asked(), total);
    await click('Go back');
    await screen.findByText(NOT_SAVED);
  }
});

test('after an attempt that may have been saved, going back does not say that nothing was', async () => {
  const answers = [new Response('', { status: 503 }), json({ error: 'expired' }, 401)];
  const tokens = ['first'];
  const request = (method) =>
    authenticatedFetchJson('/api/recipes/r1', { method }, {}, {
      getToken: async () => {
        if (tokens.length === 0) throw new SignInNotRenewedError(false);
        return tokens.shift();
      },
      retry: { fetch: async () => answers.shift(), sleep: async () => undefined, random: () => 0 },
    }).catch((err) => err);

  const afterRetry = await request('PUT');
  assert.equal(afterRetry.mayHaveApplied, true);
  assert.match(afterRetry.message, /may already have been done/);
  assert.equal(formSaveErrorMessage(afterRetry, false), MAYBE_SAVED);
  assert.equal(formSaveErrorMessage(afterRetry, true), NEW_MAYBE_SAVED);
  assert.equal(mayHaveBeenSaved(afterRetry), true);
  assert.equal(wasRefused(afterRetry), false);

  tokens.push('first');
  answers.push(json({ error: 'expired' }, 401));
  const after401 = await request('PUT');
  assert.equal(after401.mayHaveApplied, false, 'a 401 did nothing');
  assert.equal(formSaveErrorMessage(after401, true), NOT_SAVED);
  assert.equal(mayHaveBeenSaved(after401), false);
  assert.equal(wasRefused(after401), true);
});

test('a given-up save of a document is not tried again by a timer, and an import says what is left', () => {
  assert.equal(isWorthRetrying(new SignInNotRenewedError(false)), false);
  assert.equal(isWorthRetrying(new ApiError('down', 503)), true);
  const stopped = (mayHaveApplied) =>
    importMessage({
      total: 3,
      imported: 1,
      droppedLinks: 0,
      tooLarge: [],
      failure: { error: new SignInNotRenewedError(mayHaveApplied), chunk: [{ position: 1, title: 'B' }, { position: 2, title: 'C' }] },
    });
  assert.ok(stopped(false).startsWith(`Imported 1 of 3 recipes. 2 not imported: ${NOT_DONE}`));
  assert.match(stopped(true), /2 not confirmed as imported: /);
});
