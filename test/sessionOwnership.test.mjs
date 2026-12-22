// A request belongs to the session it started in: it is never sent, or sent again, under another
// one. The real API modules and the real sign-in, over a fake MSAL client and a fake fetch.
// Nothing here waits on a timer: every answer and every retry wait is a promise the test holds.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { enterLocalPreview, signInWithEntra, signOut } from '../src/api/authApi.ts';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import {
  createRecipe,
  deleteAllMyData,
  loadRecipes,
  replaceApiDependenciesForTests,
  updateRecipe,
} from '../src/api/recipesApi.ts';
import { SessionChangedError } from '../src/utils/errors.ts';
import { account, fakeMsal, interactionRequired, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const KEY = '11111111-1111-4111-8111-111111111111';
const RECIPE = { title: 'Soup' };

const STOPPED = {
  name: 'SessionChangedError',
  message: 'You signed out before this finished, so it was stopped. Sign in and try again.',
};
const MAY_BE_DONE = {
  name: 'SessionChangedError',
  message:
    'You signed out before this finished, but some or all of it may already have been done. Sign in and check your recipes before trying again.',
};

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** Calls the test answers itself: `nth(1)` resolves once the first call was made. */
function heldCalls() {
  const calls = [];
  const waiting = [];
  return {
    calls,
    add(details) {
      return new Promise((answer, fail) => {
        calls.push({ ...details, answer, fail });
        for (const wake of waiting.splice(0)) wake();
      });
    },
    async nth(n) {
      while (calls.length < n) await new Promise((wake) => waiting.push(wake));
      return calls[n - 1];
    },
  };
}

const realFetch = globalThis.fetch;
let api;
let sleeps;
let msal;
let restoreMsal;
let restoreApi;

beforeEach(() => {
  // Only the health check that sign-in makes goes through the global fetch.
  globalThis.fetch = async () => json({ storage: 'cosmos' });
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who, forceRefresh }) => tokenResult(who, forceRefresh ? 'renewed' : 'silent'),
    logoutPopup: () => undefined,
  });
  restoreMsal = replaceMsalClientForTests(msal.create);
  api = heldCalls();
  sleeps = heldCalls();
  restoreApi = replaceApiDependenciesForTests({
    getToken: getApiBearerToken,
    retry: {
      fetch: (url, init) => {
        const headers = new Headers(init.headers);
        return api.add({ url, method: init.method, token: headers.get('Authorization'), key: headers.get('Idempotency-Key') });
      },
      sleep: (ms) => sleeps.add({ ms }),
      random: () => 0,
    },
  });
});
afterEach(() => {
  restoreApi();
  restoreMsal();
  globalThis.fetch = realFetch;
  sessionStorage.clear();
});

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  await signInWithEntra();
}
async function switchTo(who) {
  await signOut();
  await signInAs(who);
}

const WRITES = [
  { name: 'delete-all', send: () => deleteAllMyData('cosmos', ['recipes']), method: 'DELETE', url: /\/api\/me\/data\?parts=recipes$/, done: { deletedCount: 2, deletedParts: ['recipes'] } },
  { name: 'a create', send: () => createRecipe(RECIPE, 'cosmos', () => KEY), method: 'POST', url: /\/api\/recipes$/, done: { id: 'r1', ...RECIPE } },
];

for (const write of WRITES) {
  test(`${write.name} answered 401 after another account signed in is not sent again as that account`, async () => {
    await signInAs(ALICE);
    const refused = assert.rejects(write.send(), STOPPED);
    const first = await api.nth(1);
    assert.equal(first.method, write.method);
    assert.match(first.url, write.url);
    assert.equal(first.token, 'Bearer access-alice-silent');

    await switchTo(BOB);
    first.answer(json({ error: 'Unauthorized' }, 401));
    await refused;
    assert.equal(api.calls.length, 1, 'nothing was sent as Bob');
    assert.deepEqual(
      msal.callsTo('acquireTokenSilent').map((c) => c.request.account.name),
      ['alice'],
      "Bob's token was not even asked for"
    );
  });

  test(`${write.name} answered 401 with the same account still signed in renews the token and is sent again`, async () => {
    await signInAs(ALICE);
    const sent = write.send();
    (await api.nth(1)).answer(json({ error: 'Unauthorized' }, 401));
    const second = await api.nth(2);
    assert.equal(second.token, 'Bearer access-alice-renewed');
    assert.equal(second.method, write.method);
    assert.equal(second.key, api.calls[0].key);
    second.answer(json(write.done));
    await sent;
    assert.equal(api.calls.length, 2);
  });

  test(`${write.name} whose account changes during the first token wait is never sent`, async () => {
    await signInAs(ALICE);
    const tokens = heldCalls();
    msal.script({ acquireTokenSilent: () => tokens.add({}) });
    const refused = assert.rejects(write.send(), STOPPED);
    const renewal = await tokens.nth(1);
    await switchTo(BOB);
    renewal.answer(tokenResult(ALICE, 'silent'));
    await refused;
    assert.equal(api.calls.length, 0);
  });

  test(`${write.name} whose account changes during a retry wait is not sent again, and may have been done`, async () => {
    await signInAs(ALICE);
    const refused = assert.rejects(write.send(), MAY_BE_DONE);
    (await api.nth(1)).answer(json({ error: 'Busy' }, 503, { 'Retry-After': '5' }));
    const wait = await sleeps.nth(1);
    assert.equal(wait.ms, 5000);
    await switchTo(BOB);
    wait.answer();
    await refused;
    assert.equal(api.calls.length, 1);
  });
}

test('the check does not rely on the token source: a token that arrives after the change is not used', async () => {
  const tokens = heldCalls();
  restoreApi();
  restoreApi = replaceApiDependenciesForTests({
    getToken: () => tokens.add({}),
    retry: { fetch: () => api.add({}) },
  });
  await signInAs(ALICE);
  const refused = assert.rejects(deleteAllMyData('cosmos', ['recipes']), STOPPED);
  const wait = await tokens.nth(1);
  await switchTo(BOB);
  wait.answer('whoever is signed in now');
  await refused;
  assert.equal(api.calls.length, 0);
});

test('a backoff wait after a dropped connection is checked too', async () => {
  await signInAs(ALICE);
  const refused = assert.rejects(deleteAllMyData('cosmos', ['recipes']), MAY_BE_DONE);
  (await api.nth(1)).fail(new TypeError('Failed to fetch'));
  const wait = await sleeps.nth(1);
  await switchTo(BOB);
  wait.answer();
  await refused;
  assert.equal(api.calls.length, 1);
});

test('a sign-out while the token is renewed after a retried write does not say that it was stopped', async () => {
  await signInAs(ALICE);
  const refused = assert.rejects(deleteAllMyData('cosmos', ['recipes']), MAY_BE_DONE);
  (await api.nth(1)).answer(json({ error: 'Busy' }, 503));
  (await sleeps.nth(1)).answer();
  const second = await api.nth(2);
  const tokens = heldCalls();
  msal.script({ acquireTokenSilent: () => tokens.add({}) });
  second.answer(json({ error: 'Unauthorized' }, 401));
  const renewal = await tokens.nth(1);
  await signOut();
  renewal.fail(interactionRequired());
  await refused;
  assert.equal(api.calls.length, 2);
  assert.equal(msal.callsTo('acquireTokenPopup').length, 0);
});

test('signing back in as the same person does not revive a request from before the sign-out', async () => {
  await signInAs(ALICE);
  const refused = assert.rejects(deleteAllMyData('cosmos', ['recipes']), STOPPED);
  const first = await api.nth(1);
  await switchTo(ALICE);
  first.answer(json({ error: 'Unauthorized' }, 401));
  await refused;
  assert.equal(api.calls.length, 1);
});

test('the next page of a list is not asked for under another account', async () => {
  await signInAs(ALICE);
  const refused = assert.rejects(loadRecipes('cosmos'), STOPPED);
  const page = await api.nth(1);
  await switchTo(BOB);
  page.answer(json({ storage: 'cosmos', recipes: [], continuationToken: 'next' }));
  await refused;
  assert.equal(api.calls.length, 1);
});

test('an aborted request still ends with its own abort reason after the account changed', async () => {
  await signInAs(ALICE);
  const controller = new AbortController();
  const refused = assert.rejects(loadRecipes('cosmos', controller.signal), { name: 'AbortError' });
  const first = await api.nth(1);
  await switchTo(BOB);
  controller.abort();
  first.answer(json({ error: 'Unauthorized' }, 401));
  await refused;
});

test('the read that follows an update which may have been saved stays in its session, and does not deny the save', async () => {
  await signInAs(ALICE);
  const refused = assert.rejects(updateRecipe('r1', RECIPE, { id: 'r1' }, 'cosmos', '"v1"'), MAY_BE_DONE);
  (await api.nth(1)).answer(json({ error: 'Busy' }, 503));
  (await sleeps.nth(1)).answer();
  const second = await api.nth(2);
  await switchTo(BOB);
  second.answer(json({ error: 'Changed' }, 412, { ETag: '"v2"' }));
  await refused;
  assert.equal(api.calls.length, 2, 'the recipe was not read as Bob');
});

test('local preview, which has no account, sends without a token and still retries', async () => {
  enterLocalPreview('Kitchen', 'local-file');
  const saved = createRecipe(RECIPE, 'local-file', () => KEY);
  (await api.nth(1)).answer(json({ error: 'Busy' }, 503));
  (await sleeps.nth(1)).answer();
  (await api.nth(2)).answer(json({ id: 'r1', ...RECIPE }));
  assert.equal((await saved).recipe.id, 'r1');
  assert.deepEqual(api.calls.map((c) => c.token), [null, null]);
});

test('local preview: a request from before the sign-out is not sent again after it', async () => {
  enterLocalPreview('Kitchen', 'local-file');
  const refused = assert.rejects(deleteAllMyData('local-file', ['recipes']), MAY_BE_DONE);
  (await api.nth(1)).answer(json({ error: 'Busy' }, 503));
  const wait = await sleeps.nth(1);
  await signOut();
  enterLocalPreview('Somebody else', 'local-file');
  wait.answer();
  await refused;
  assert.equal(api.calls.length, 1);
});

test('the refusal names no account and holds no token', () => {
  for (const err of [new SessionChangedError(false), new SessionChangedError(true)]) {
    assert.doesNotMatch(err.message, /alice|bob|bearer|access-/i);
  }
});
