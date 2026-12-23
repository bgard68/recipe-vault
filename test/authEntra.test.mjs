// Entra sign-in with a fake MSAL client: tokens are kept in the tab's session storage, the API gets
// the access token and never the ID token, renewal falls back to a pop-up, and a token for another
// account is refused.
import './support/dom.mjs';
import { API_SCOPE } from './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { waitFor } from '@testing-library/react';
import {
  getApiBearerToken,
  refreshEntraSession,
  replaceMsalClientForTests,
  signInWithEntra,
  signOutOfEntra,
} from '../src/api/authEntra.ts';
import { allowRenewalWindows, getRenewalStep, giveUpRenewal } from '../src/api/authRenewal.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';
import { loadRecipes } from '../src/api/recipesApi.ts';
import { account, fakeMsal, interactionRequired, popupBlocked, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const DIFFERENT_ACCOUNT = /not the Microsoft account you are signed in with/;

const realFetch = globalThis.fetch;
let requests;
let restoreMsal = () => undefined;

const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), headers: new Headers(init?.headers) });
    return json(String(url).endsWith('/api/health') ? { storage: 'cosmos' } : { recipes: [], storage: 'cosmos' });
  };
});
afterEach(() => {
  restoreMsal();
  globalThis.fetch = realFetch;
});

/** Alice signed in through the pop-up; her silent renewals work unless `methods` says otherwise. */
async function signedInAsAlice(methods = {}) {
  const msal = fakeMsal({
    loginPopup: () => tokenResult(ALICE),
    acquireTokenSilent: () => tokenResult(ALICE, 'silent'),
    logoutPopup: () => undefined,
    ...methods,
  });
  restoreMsal = replaceMsalClientForTests(msal.create);
  await signInWithEntra();
  requests.length = 0;
  return msal;
}

const needsPopup = {
  acquireTokenSilent: () => {
    throw interactionRequired();
  },
};

test("MSAL is told to keep tokens in this tab's session storage", async () => {
  const msal = await signedInAsAlice();
  assert.equal(msal.configs.length, 1);
  assert.equal(msal.configs[0].cache.cacheLocation, 'sessionStorage');
});

test('the API gets the access token, not the ID token, and the API scope is asked for', async () => {
  const msal = await signedInAsAlice();
  await loadRecipes('cosmos');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get('Authorization'), 'Bearer access-alice-silent');
  assert.ok(msal.callsTo('acquireTokenSilent')[0].request.scopes.includes(API_SCOPE));
});

test('when silent renewal needs the user, the pop-up is used and its token returned', async () => {
  const msal = await signedInAsAlice({ ...needsPopup, acquireTokenPopup: () => tokenResult(ALICE, 'popup') });
  assert.equal(await getApiBearerToken(), 'access-alice-popup');
  const [popup] = msal.callsTo('acquireTokenPopup');
  assert.equal(popup.request.account, ALICE);
});

test('a blocked renewal pop-up waits for the user, and any other silent failure opens no pop-up', async () => {
  const msal = await signedInAsAlice({
    ...needsPopup,
    acquireTokenPopup: () => {
      throw popupBlocked();
    },
  });
  const outcome = getApiBearerToken().then(
    (token) => ({ token }),
    (err) => err.name
  );
  await waitFor(() => assert.equal(getRenewalStep(), 'blocked'));
  giveUpRenewal();
  assert.equal(await outcome, 'SignInNotRenewedError', 'no token, so the request is not sent');
  assert.equal(msal.callsTo('acquireTokenPopup').length, 1);

  // As the user's next click does. Without it no pop-up could open, whatever the failure.
  allowRenewalWindows();
  msal.script({
    acquireTokenSilent: () => {
      throw popupBlocked();
    },
  });
  assert.equal(await getApiBearerToken(), null);
  assert.equal(msal.callsTo('acquireTokenPopup').length, 1);
});

test('a renewal that comes back as another account sends nothing and leaves the session alone', async () => {
  await signedInAsAlice({ ...needsPopup, acquireTokenPopup: () => tokenResult(BOB) });
  const before = getCurrentSession();

  await assert.rejects(loadRecipes('cosmos'), DIFFERENT_ACCOUNT);
  assert.deepEqual(requests, [], 'no request was sent, with or without a token');
  assert.equal(getCurrentSession(), before);
  assert.equal(before.userId, 'oid-alice');

  await assert.rejects(refreshEntraSession(), DIFFERENT_ACCOUNT);
  assert.equal(getCurrentSession(), before);
});

test('after a renewal as another account, the next one is still for the signed-in account', async () => {
  const msal = await signedInAsAlice({ ...needsPopup, acquireTokenPopup: () => tokenResult(BOB) });
  await assert.rejects(getApiBearerToken(), DIFFERENT_ACCOUNT);
  msal.script({ acquireTokenPopup: () => tokenResult(ALICE, 'popup') });
  assert.equal(await getApiBearerToken(), 'access-alice-popup');
  assert.equal(msal.callsTo('acquireTokenPopup')[1].request.account, ALICE);
});

/** An MSAL answer the test gives when it wants to; `asked` resolves once it was asked for. */
function heldAnswer() {
  const held = {};
  held.asked = new Promise((resolve) => {
    held.method = () => {
      resolve();
      return new Promise((answer, fail) => Object.assign(held, { answer, fail }));
    };
  });
  return held;
}
const SIGNED_OUT = { message: 'You signed out before this finished, so it was stopped. Sign in and try again.' };

test('a renewal that finishes after sign-out gives no token', async () => {
  const popup = heldAnswer();
  await signedInAsAlice({ ...needsPopup, acquireTokenPopup: popup.method });
  const renewal = getApiBearerToken();
  await popup.asked;
  await signOutOfEntra();
  popup.answer(tokenResult(ALICE, 'popup'));
  await assert.rejects(renewal, SIGNED_OUT);
});

test('a silent renewal that finishes after another account signed in gives no token and leaves that session alone', async () => {
  const silent = heldAnswer();
  const msal = await signedInAsAlice({ acquireTokenSilent: silent.method });
  const renewal = getApiBearerToken();
  await silent.asked;
  await signOutOfEntra();
  msal.script({ loginPopup: () => tokenResult(BOB) });
  await signInWithEntra();
  const bobs = getCurrentSession();

  silent.answer({ ...tokenResult(ALICE, 'silent'), expiresOn: new Date('2031-01-01T00:00:00.000Z') });
  await assert.rejects(renewal, SIGNED_OUT);
  assert.equal(getCurrentSession(), bobs, 'neither the account nor the token expiry changed');
  assert.equal(bobs.userId, 'oid-bob');
  assert.equal(msal.callsTo('acquireTokenSilent')[0].request.account, ALICE);
});

test('a silent renewal that needs the user after sign-out opens no pop-up', async () => {
  const silent = heldAnswer();
  const msal = await signedInAsAlice({ acquireTokenSilent: silent.method });
  const renewal = getApiBearerToken();
  await silent.asked;
  await signOutOfEntra();
  silent.fail(interactionRequired());
  await assert.rejects(renewal, SIGNED_OUT);
  assert.equal(msal.callsTo('acquireTokenPopup').length, 0);
});

test('sign-in stops when the API stays down, rather than opening a browser-only session', async (t) => {
  const msal = fakeMsal({ loginPopup: () => tokenResult(ALICE) });
  restoreMsal = replaceMsalClientForTests(msal.create);
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  // The wait for the API lasts 90 seconds; run it on a fake clock.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let failure = null;
  const signIn = signInWithEntra().catch((err) => {
    failure = err;
  });
  for (let i = 0; i < 100 && !failure; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(2000);
  }
  await signIn;
  assert.match(failure.message, /recipe service is not responding/);
  assert.equal(getCurrentSession(), null);
  assert.equal(await getApiBearerToken(), null);
});
