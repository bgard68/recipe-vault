// The real App with two people on one page, over a fake MSAL client and a scripted API: whatever the
// first one left open is gone once their session has ended, whether they signed out or a list load
// was answered 401, so the next one neither sees it nor saves it into their own account. Every
// answer is a promise the test holds.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const EXPIRED =
  'Your session expired. Please sign in again. On a shared computer, your Microsoft account may still be signed in.';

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
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const listOf = (...recipes) =>
  json(200, {
    storage: 'cosmos',
    recipes,
    etags: Object.fromEntries(recipes.map((r) => [r.id, '"v1"'])),
    continuationToken: null,
  });

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
/** Requests waiting for the test's answer, oldest first. */
let pending;
let msal;
let restoreMsal;
let restoreApi;

beforeEach(() => {
  pending = [];
  console.error = () => undefined; // The failures scripted here are logged by design.
  // Only the health check goes through the global fetch.
  globalThis.fetch = async () => json(200, { storage: 'cosmos' });
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who, forceRefresh }) => tokenResult(who, forceRefresh ? 'renewed' : 'silent'),
    logoutPopup: () => undefined,
  });
  restoreMsal = replaceMsalClientForTests(msal.create);
  restoreApi = replaceApiDependenciesForTests({
    getToken: getApiBearerToken,
    retry: {
      fetch: (url, init) =>
        new Promise((resolve, reject) => {
          const token = new Headers(init.headers).get('Authorization');
          pending.push({ method: init.method ?? 'GET', url, token, resolve });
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
  restoreMsal();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  sessionStorage.clear();
});

const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const answer = (request, response) => act(async () => request.resolve(response));
/** The headings of the dialogs on screen. Text, because a failing assert on an element prints its whole graph. */
const openDialogs = () =>
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].map((dialog) =>
    document.getElementById(dialog.getAttribute('aria-labelledby')).textContent.trim()
  );

/** Waits for the next request, which must use `method`, and returns it unanswered. */
async function nextRequest(method) {
  await waitFor(() => assert.ok(pending.length > 0, `no ${method} was sent`));
  const request = pending.shift();
  assert.equal(request.method, method);
  return request;
}

/** Signs in from the sign-in screen and answers the first list load. */
async function signInAs(who, ...recipes) {
  msal.script({ loginPopup: () => tokenResult(who) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  const load = await nextRequest('GET');
  assert.match(load.token, new RegExp(`access-${who.name}-`));
  await answer(load, listOf(...recipes));
}

/** Leaves a delete-all waiting for its answer; its failure is what reloads the list. */
async function startDeleteAll() {
  click('Account');
  click(/Delete My Data/);
  fireEvent.click(screen.getByRole('checkbox', { name: /^Recipes/ }));
  fireEvent.change(document.querySelector('input[name="confirmDeleteAll"]'), { target: { value: 'DELETE' } });
  click('Delete recipes');
  return await nextRequest('DELETE');
}

/** Everything a person can leave open, by the heading of its dialog. */
const LEFT_OPEN = {
  'the open recipe': { heading: /Soup/, open: async () => click('Soup') },
  'the recipe form': {
    heading: /Edit/,
    open: async () => {
      click('Soup');
      click('Edit Recipe');
    },
  },
  'a save conflict': {
    heading: /Changed elsewhere/,
    open: async () => {
      click('Soup');
      click('Edit Recipe');
      click('Save Changes');
      await answer(await nextRequest('PUT'), json(412, { error: 'Changed' }, { ETag: '"v2"' }));
      await waitFor(() => assert.ok(button('Keep my changes')));
    },
  },
  'the account dialog': { heading: /Account & Security/, open: async () => click('Account') },
  'the restore-samples dialog': {
    heading: /Restore sample recipes/,
    open: async () => {
      click('Restore sample recipes');
      click('Add back missing samples');
      await answer(await nextRequest('POST'), json(500, { error: 'Alice only' }));
      await waitFor(() => assert.ok(screen.getByText('Alice only')));
    },
  },
  'the delete-all dialog': { heading: /Delete my data/, open: async () => undefined, keepsDeleteAll: true },
};

const ENDINGS = {
  'the session expired': async ({ heading, keepsDeleteAll }, deletion) => {
    await answer(deletion, json(500, { error: 'Alice only' }));
    const reload = await nextRequest('GET');
    if (!keepsDeleteAll) click('Close delete my data');
    assert.ok(openDialogs().some((name) => heading.test(name)), openDialogs().join());
    // The API client renews the token and asks once more before it gives up on the session.
    await answer(reload, json(401, { error: 'Unauthorized' }));
    await answer(await nextRequest('GET'), json(401, { error: 'Unauthorized' }));
    const message = await screen.findByText(EXPIRED);
    assert.equal(message.closest('[role="alert"]') !== null, true, 'the message is announced');
    assert.ok(button(/Sign In \/ Create Account/));
  },
  'they signed out': async ({ heading }, deletion) => {
    await answer(deletion, json(400, { error: 'Alice only' }));
    await answer(await nextRequest('GET'), listOf(recipe('r1', 'Soup')));
    assert.ok(openDialogs().some((name) => heading.test(name)), openDialogs().join());
    fireEvent.click(document.querySelector('header button[aria-label="Sign out"]'));
  },
};

for (const [ending, end] of Object.entries(ENDINGS)) {
  for (const [name, left] of Object.entries(LEFT_OPEN)) {
    test(`${name} is closed for the next person once ${ending}`, async () => {
      render(h(App));
      await signInAs(ALICE, recipe('r1', 'Soup'));
      const deletion = await startDeleteAll();
      await left.open();
      await end(left, deletion);

      await signInAs(BOB, recipe('b1', 'Bread'));
      assert.deepEqual(openDialogs(), []);
      assert.ok(button('Bread'));
      assert.equal(screen.queryByText('Soup') === null, true);
      assert.deepEqual(pending, []);
    });
  }
}

test("after an expiry, the first person's conflicting edits cannot be saved with the next person's token", async () => {
  render(h(App));
  await signInAs(ALICE, recipe('r1', 'Soup'));
  const deletion = await startDeleteAll();
  await LEFT_OPEN['a save conflict'].open();
  await ENDINGS['the session expired'](LEFT_OPEN['a save conflict'], deletion);
  await signInAs(BOB, recipe('b1', 'Bread'));

  // Whatever still offers to keep the changes is clicked, as the next person might.
  await act(async () => {
    for (const keep of screen.queryAllByRole('button', { name: 'Keep my changes' })) fireEvent.click(keep);
  });
  assert.deepEqual(pending.map(({ method, url, token }) => ({ method, url, token })), []);
});

test("the next person's restore and delete-all dialogs open without the first one's errors", async () => {
  render(h(App));
  await signInAs(ALICE, recipe('r1', 'Soup'));
  const deletion = await startDeleteAll();
  await LEFT_OPEN['the restore-samples dialog'].open();
  await ENDINGS['the session expired']({ heading: /Restore/, keepsDeleteAll: true }, deletion);
  await signInAs(BOB, recipe('b1', 'Bread'));

  click('Restore sample recipes');
  assert.equal(screen.queryByText('Alice only') === null, true);
  click('Close restore sample recipes');
  click('Account');
  click(/Delete My Data/);
  assert.deepEqual(openDialogs(), ['Delete my data']);
  assert.equal(screen.queryByText('Alice only') === null, true);
});

const combobox = (name) => screen.getByRole('combobox', { name });
const chosenFilters = () => ({
  search: screen.getByRole('searchbox', { name: 'Search recipes' }).value,
  pressed: [...document.querySelectorAll('.filter-bar [aria-pressed="true"]')].map((pill) => pill.textContent.trim()),
  type: combobox('Recipe type').value,
  // Undefined without the drop-down, which is there only for recipes that have a holiday.
  holiday: screen.queryByRole('combobox', { name: 'Holiday' })?.value,
  sort: combobox('Sort recipes').value,
});
function chooseFilters() {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search recipes' }), { target: { value: 'soup' } });
  fireEvent.change(combobox('Recipe type'), { target: { value: 'Dinner' } });
  fireEvent.change(combobox('Holiday'), { target: { value: 'easter' } });
  click('Favorites');
  fireEvent.change(combobox('Sort recipes'), { target: { value: 'title' } });
}

for (const [ending, end] of Object.entries(ENDINGS)) {
  test(`the search, filters and sort order are back to the start for the next person once ${ending}`, async () => {
    render(h(App));
    // Both have an Easter recipe, or the next person would have no Holiday drop-down to look at.
    await signInAs(ALICE, { ...recipe('r1', 'Soup'), tags: ['easter'] });
    const atStart = { search: '', pressed: [], type: 'All', holiday: '', sort: 'updated' };
    assert.deepEqual(chosenFilters(), atStart);
    chooseFilters();
    assert.deepEqual(chosenFilters(), {
      search: 'soup',
      pressed: ['Favorites'],
      type: 'Dinner',
      holiday: 'easter',
      sort: 'title',
    });

    await end(LEFT_OPEN['the delete-all dialog'], await startDeleteAll());
    await signInAs(BOB, { ...recipe('b1', 'Bread'), tags: ['easter'] });
    assert.deepEqual(chosenFilters(), atStart);
    assert.ok(button('Bread'));
  });
}

/** Ends Alice's session by a 401 while `running` waits for its answer. */
async function expireWhile(running) {
  render(h(App));
  await signInAs(ALICE, recipe('r1', 'Soup'));
  const deletion = await startDeleteAll();
  const answerLate = await running();
  await ENDINGS['the session expired']({ heading: /./, keepsDeleteAll: true }, deletion);
  return answerLate;
}
function assertStillExpired() {
  assert.ok(button(/Sign In \/ Create Account/));
  assert.ok(screen.getByText(EXPIRED));
  assert.equal(getCurrentSession(), null);
  // The refusal of a stopped request says "You signed out", which is not what happened.
  assert.doesNotMatch(document.body.textContent, /You signed out/);
  assert.deepEqual(msal.callsTo('logoutPopup'), []);
}

test('a token refresh still running when the session expires does not sign the person back in', async () => {
  const renew = await expireWhile(async () => {
    const answerSilently = ({ account: who }) => tokenResult(who, 'silent');
    let renewed;
    msal.script({ acquireTokenSilent: () => new Promise((resolve) => (renewed = resolve)) });
    click('Account');
    click('Renew Sign-In');
    await waitFor(() => assert.ok(renewed));
    msal.script({ acquireTokenSilent: answerSilently });
    return renewed;
  });
  await act(async () => renew(tokenResult(ALICE, 'renewed')));
  assertStillExpired();
});

test('a save still running when the session expires is not sent again', async () => {
  const save = await expireWhile(async () => {
    click('Soup');
    click('Edit Recipe');
    click('Save Changes');
    return await nextRequest('PUT');
  });
  await answer(save, json(401, { error: 'Unauthorized' }));
  assert.deepEqual(pending, []);
  assertStillExpired();
});

for (const who of [ALICE, BOB]) {
  test(`after an expiry, ${who.name} can sign in and work right away`, async () => {
    await expireWhile(async () => undefined);
    assertStillExpired();
    await signInAs(who, recipe('n1', 'Noodles'));
    assert.equal(screen.queryByText(/session expired/) === null, true);

    click('Noodles');
    click('Edit Recipe');
    click('Save Changes');
    const save = await nextRequest('PUT');
    assert.match(save.token, new RegExp(`access-${who.name}-`));
    await answer(save, json(200, recipe('n1', 'Noodles'), { ETag: '"v2"' }));
    await waitFor(() => assert.ok(screen.getByText('Recipe updated')));
    assert.deepEqual(msal.callsTo('logoutPopup'), []);
  });
}

test('renewing the token closes nothing and keeps the list and the search', async () => {
  render(h(App));
  await signInAs(ALICE, recipe('r1', 'Soup'));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search recipes' }), { target: { value: 'soup' } });
  await LEFT_OPEN['a save conflict'].open();
  click('Restore sample recipes');
  click('Account');
  const before = openDialogs();
  assert.equal(before.length, 4, before.join());

  // The renewal is held and answered inside act, which also runs the effects it causes: a clean-up
  // by mistake would otherwise come only after the checks below.
  let renewed;
  msal.script({ acquireTokenSilent: () => new Promise((resolve) => (renewed = resolve)) });
  click('Renew Sign-In');
  await waitFor(() => assert.ok(renewed));
  await act(async () => renewed(tokenResult(ALICE, 'renewed')));
  assert.ok(screen.getByText('Your sign-in was renewed.'));
  assert.equal(msal.callsTo('acquireTokenSilent').at(-1).request.forceRefresh, true);
  assert.deepEqual(openDialogs(), before);
  assert.ok(button('Soup'));
  assert.equal(chosenFilters().search, 'soup');
  assert.deepEqual(pending, [], 'the list was not loaded again');
});
