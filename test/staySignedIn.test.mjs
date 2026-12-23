// Staying signed in over a reload: the real App over the installed MSAL, with only the network, the
// pop-up and Microsoft's answers scripted (support/scriptedMicrosoft.mjs). What MSAL stores in the tab,
// who is resumed from it, and everything that has to remove it. No assertion prints what is stored.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { App } from '../src/App.tsx';
import { getApiBearerToken, signInWithEntra } from '../src/api/authEntra.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';
import { json, scriptMicrosoft } from './support/scriptedMicrosoft.mjs';

const SIGN_IN = /Sign In \/ Create Account/;
const DEMO_LABEL = 'Demo: saved only in this browser';
const SIGN_IN_ID_KEY = 'recipe-vault.sign-in-id.v1';
const SIGNED_OUT_ELSEWHERE =
  'You signed out in another tab, so this tab is signed out too. Anything not saved here is lost.';

const realAssign = window.location.assign;
const realConsoleError = console.error;
const sessionStorageProperty = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
let microsoft;
let navigations;
let logged;
/** The bearer token of each recipe list load. */
let listTokens;
let answerHealth;
let answerList;

const recipe = (title, userId) => ({
  id: `id-${title}`,
  userId,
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

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  navigations = [];
  logged = [];
  listTokens = [];
  window.location.assign = (url) => navigations.push(url);
  console.error = (...args) => logged.push(args.map(String).join(' '));
  answerHealth = () => json({ storage: 'cosmos' });
  // Each person has one recipe of their own, by the token the request carries.
  answerList = (name) =>
    json({ recipes: [recipe(`Soup of ${name}`, `oid-${name}`)], storage: 'cosmos', etags: {}, continuationToken: null });
  microsoft = scriptMicrosoft();
  microsoft.api = (url, init) => {
    if (url.endsWith('/api/health')) return answerHealth();
    const token = new Headers(init?.headers).get('Authorization');
    listTokens.push(token);
    return answerList(token?.replace('Bearer access-', ''));
  };
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'sessionStorage', sessionStorageProperty);
  microsoft.restore();
  window.location.assign = realAssign;
  console.error = realConsoleError;
});

const button = (name) => screen.findByRole('button', { name });
const click = async (name) => fireEvent.click(await button(name));
const shows = (text) => screen.queryByText(text) !== null;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));

function load(address = window.location.pathname + window.location.search) {
  cleanup();
  window.history.replaceState(null, '', address);
  microsoft.load();
  render(h(App));
}

/** Signs in on the sign-in screen, in the next pop-up. */
async function signInAs(name) {
  const number = microsoft.popups.length + 1;
  await click(SIGN_IN);
  const popup = await microsoft.popup(number);
  await act(() => microsoft.finish(popup, name));
  await screen.findByText(`Soup of ${name}`);
}

/** Everything the tab holds, names and values, as one text to search. */
const stored = () =>
  Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i))
    .map((key) => `${key}=${sessionStorage.getItem(key)}`)
    .join('\n');
const holds = (name) => stored().toLowerCase().includes(name);
/** True when the tab holds an account, a token or the sign-in's id. */
const holdsSignIn = () => /access-|refresh-|"secret"|homeaccountid|sign-in-id/i.test(stored());

/** The stored entry of that kind, as MSAL names it, changed by `change`. */
function changeStored(kind, change) {
  const key = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)).find((k) => k.includes(`|${kind}|`));
  assert.ok(key, `an ${kind} is stored`);
  sessionStorage.setItem(key, change(sessionStorage.getItem(key)));
}
const expireAccessToken = () =>
  changeStored('accesstoken', (value) => JSON.stringify({ ...JSON.parse(value), expiresOn: '1000', extendedExpiresOn: '1000' }));

const interactionRequired = () => json({ error: 'interaction_required', error_description: 'test' }, 400);

test('a reload stays signed in without a pop-up, and only this tab holds the tokens', async () => {
  load();
  await signInAs('alice');
  // As MSAL stores them: plain text, which is why everything below has to remove them.
  for (const token of ['access-alice', 'refresh-alice']) assert.ok(holds(token), 'the token is in sessionStorage');
  assert.equal(localStorage.length === 0 || !/alice/i.test(JSON.stringify({ ...localStorage })), true);
  assert.equal(document.cookie === '', true, 'no cookie is set');

  load();
  await screen.findByText('Soup of alice');
  assert.equal(microsoft.popups.length, 1, 'no second pop-up');
  assert.equal(getCurrentSession().userId, 'oid-alice');
  assert.equal(listTokens.at(-1) === 'Bearer access-alice', true);
});

test('a reload while the recipe service wakes up goes on with the sign-in just made', async () => {
  load();
  let wake;
  await click(SIGN_IN);
  answerHealth = () => new Promise((resolve) => (wake = () => resolve(json({ storage: 'cosmos' }))));
  await act(async () => microsoft.finish(await microsoft.popup(1), 'alice'));
  await waitFor(() => assert.ok(wake, 'the wake-up check is waiting'));
  assert.equal(getCurrentSession(), null);

  answerHealth = () => json({ storage: 'cosmos' });
  load();
  await screen.findByText('Soup of alice');
  assert.equal(microsoft.popups.length, 1);
});

test('an expired access token is renewed on reload with the stored refresh token', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  let renewals = 0;
  const renew = microsoft.renew;
  microsoft.renew = (name) => {
    renewals += 1;
    return renew(name);
  };
  load();
  await screen.findByText('Soup of alice');
  assert.equal(renewals, 1);
  assert.equal(microsoft.popups.length, 1);
});

test('a stored sign-in Microsoft no longer accepts ends on the sign-in screen, which says so, with nothing left', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  microsoft.renew = interactionRequired;
  load();
  await button(SIGN_IN);
  assert.match(screen.getByRole('alert').textContent, /^Your session expired\. Please sign in again\./);
  assert.equal(holdsSignIn(), false);
  assert.equal(microsoft.popups.length, 1, 'no pop-up nobody asked for');
});

test('a refused refresh token, with no answer in the hidden frame either, ends on the same screen', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  microsoft.renew = () => json({ error: 'invalid_grant', error_description: 'test' }, 400);
  load();
  await button(SIGN_IN);
  assert.match(screen.getByRole('alert').textContent, /^Your session expired\. Please sign in again\./);
  assert.equal(holdsSignIn(), false);
});

test('a reload whose renewal is answered for somebody else signs nobody in', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  const renew = microsoft.renew;
  microsoft.renew = () => renew('bob');
  load();
  await button(SIGN_IN);
  assert.equal(getCurrentSession(), null);
  assert.equal(holdsSignIn(), false);
});

test('a sign-out in a duplicate while the token is renewed on reload signs nobody in', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  let answer;
  const renew = microsoft.renew;
  microsoft.renew = (name) => new Promise((resolve) => (answer = () => resolve(renew(name))));
  load();
  await waitFor(() => assert.ok(answer));
  otherTab().say(sessionStorage.getItem(SIGN_IN_ID_KEY));
  await waitFor(() => assert.equal(holdsSignIn(), false));
  await act(async () => answer());
  await button(SIGN_IN);
  assert.equal(getCurrentSession(), null);
  assert.equal(holdsSignIn(), false);
});

const unreachable = () => {
  throw new TypeError('Failed to fetch');
};

/** Loads the page while the recipe service stays down: it gives up after 90 seconds, here on a fake clock. */
async function loadUntilApiGivesUp(t) {
  answerHealth = unreachable;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  load();
  for (let i = 0; i < 100 && shows('Checking session...'); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(2000);
    });
  }
  t.mock.timers.reset();
}

/** The page says why, and offers nothing that would look as if nobody were signed in. */
function assertStillSignedIn(message) {
  assert.equal(screen.getByRole('alert').textContent, message);
  assert.deepEqual(
    screen.getAllByRole('button').map((b) => b.textContent),
    ['Try again', 'Sign out']
  );
  assert.equal(holdsSignIn(), true);
  assert.equal(getCurrentSession(), null);
}

const API_SILENT =
  'You are still signed in on this tab, but the recipe service is not responding. Wait a minute, then try again.';
const MICROSOFT_SILENT =
  'You are still signed in on this tab, but your sign-in could not be renewed. Wait a minute, then try again.';

test('when Microsoft cannot be reached the page says who is still signed in, and trying again goes on', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  const renew = microsoft.renew;
  microsoft.renew = unreachable;
  load();
  await button('Try again');
  assertStillSignedIn(MICROSOFT_SILENT);
  assert.equal(await getApiBearerToken(), null);

  const realReload = window.location.reload;
  let reloads = 0;
  window.location.reload = () => {
    reloads += 1;
  };
  try {
    await click('Try again');
  } finally {
    window.location.reload = realReload;
  }
  assert.equal(reloads, 1);
  microsoft.renew = renew;
  load();
  await screen.findByText('Soup of alice');
});

test('when the recipe service stays down the page says the same, and a reload goes on', async (t) => {
  load();
  await signInAs('alice');
  await loadUntilApiGivesUp(t);
  assertStillSignedIn(API_SILENT);
  answerHealth = () => json({ storage: 'cosmos' });
  load();
  await screen.findByText('Soup of alice');
});

test('signing out from there ends the Microsoft sign-in and the duplicates, like any sign-out', async (t) => {
  load();
  await signInAs('alice');
  const id = sessionStorage.getItem(SIGN_IN_ID_KEY);
  await loadUntilApiGivesUp(t);
  const other = otherTab();
  let heldAtOpen;
  microsoft.onOpen = () => {
    heldAtOpen = holdsSignIn();
    return true;
  };
  await click('Sign out');
  const popup = await microsoft.popup(2);
  assert.ok(popup.pathname.endsWith('/logout'));
  assert.equal(popup.searchParams.get('logout_hint'), 'hint-alice', 'for the stored account');
  assert.equal(heldAtOpen, false);
  await waitFor(() => assert.equal(other.heard.length, 1));
  assert.equal(other.heard[0] === id, true);
  await act(() => microsoft.finish(popup));
  await button(SIGN_IN);
  await button('Try the demo');
  assert.equal(screen.queryByRole('alert') === null, true, 'it no longer says that anybody is signed in');
  load();
  await button(SIGN_IN);
});

test('a sign-out from there that Microsoft did not finish is told', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  microsoft.renew = unreachable;
  load();
  await button('Try again');
  microsoft.onOpen = () => false;
  await click('Sign out');
  await screen.findByText(/signing out of Microsoft did not finish/);
  assert.equal(holdsSignIn(), false);
  await button(SIGN_IN);
});

test('after signing out from there the focus is on the sign-in button, and a page that opens on it moves no focus', async () => {
  load();
  await signInAs('alice');
  expireAccessToken();
  microsoft.renew = unreachable;
  load();
  const signOut = await button('Sign out');
  signOut.focus();
  fireEvent.click(signOut);
  // Compared to true: a failed assert.equal on an element takes minutes to print it.
  const signIn = await button(SIGN_IN);
  assert.equal(document.activeElement === signIn, true);
  // False when the key press was prevented, and then a browser does not press the button.
  assert.equal(fireEvent.keyDown(signIn, { key: 'Enter', repeat: true }), false, 'Enter held on "Sign out" does not sign in');
  assert.equal(fireEvent.keyDown(signIn, { key: 'Enter' }), true);
  await act(async () => microsoft.finish(await microsoft.popup(2)));
  assert.equal(document.activeElement === (await button(SIGN_IN)), true, 'still, once Microsoft has answered');

  load();
  await button(SIGN_IN);
  assert.equal(document.activeElement === document.body, true);
});

test('a sign-out in a duplicate while a page waits in vain does not leave it saying "still signed in"', async (t) => {
  load();
  await signInAs('alice');
  expireAccessToken();
  let fail;
  microsoft.renew = () => new Promise((_resolve, reject) => (fail = () => reject(new TypeError('Failed to fetch'))));
  load();
  await waitFor(() => assert.ok(fail));
  otherTab().say(sessionStorage.getItem(SIGN_IN_ID_KEY));
  await waitFor(() => assert.equal(holdsSignIn(), false));
  // MSAL may try once more by itself.
  microsoft.renew = unreachable;
  await act(async () => fail());
  await button(SIGN_IN);
  assert.equal(screen.getByRole('alert').textContent, SIGNED_OUT_ELSEWHERE);

  await signInAs('alice');
  let checks = 0;
  const id = sessionStorage.getItem(SIGN_IN_ID_KEY);
  const other = otherTab();
  const loading = loadUntilApiGivesUp(t);
  answerHealth = () => {
    checks += 1;
    if (checks === 2) other.say(id);
    return unreachable();
  };
  await loading;
  await button(SIGN_IN);
  assert.equal(screen.getByRole('alert').textContent, SIGNED_OUT_ELSEWHERE);
});

test('a sign-out in a duplicate while a new sign-in waits for the recipe service stops that sign-in', async () => {
  load();
  let wake;
  await click(SIGN_IN);
  answerHealth = () => new Promise((resolve) => (wake = () => resolve(json({ storage: 'cosmos' }))));
  await act(async () => microsoft.finish(await microsoft.popup(1), 'alice'));
  await waitFor(() => assert.ok(wake, 'the wake-up check is waiting'));
  otherTab().say(sessionStorage.getItem(SIGN_IN_ID_KEY));
  await waitFor(() => assert.equal(holdsSignIn(), false));
  const lists = listTokens.length;
  await act(async () => wake());
  await settle();
  await button(SIGN_IN);
  assert.equal(getCurrentSession(), null);
  assert.equal(listTokens.length, lists, 'no list was loaded');
  assert.ok(shows(SIGNED_OUT_ELSEWHERE));
});

/** Ways MSAL's data can be damaged. The installed MSAL throws on the first four and "every value cut short". */
const DAMAGE = {
  // The parser's own error quotes this one, the account's name included.
  'an account list that is not JSON': () => sessionStorage.setItem('msal.4.account.keys', 'alice.tenant'),
  'the account list cut short': () => sessionStorage.setItem('msal.4.account.keys', '["alice.tenant|login.exam'),
  'the token list cut short': () =>
    sessionStorage.setItem(`msal.4.token.keys.${globalThis.testViteEnv.VITE_ENTRA_CLIENT_ID}`, '{"idToken":["alice.ten'),
  'an account list of the wrong kind': () => sessionStorage.setItem('msal.4.account.keys', '{"alice":1}'),
  'every value cut short': () => {
    for (const key of Object.keys({ ...sessionStorage })) sessionStorage.setItem(key, sessionStorage.getItem(key).slice(0, 25));
  },
  'every value empty': () => {
    for (const key of Object.keys({ ...sessionStorage })) sessionStorage.setItem(key, '');
  },
};
for (const [what, damage] of Object.entries(DAMAGE)) {
  test(`damaged storage (${what}) signs out, says nothing about the user in the log, and allows a new sign-in`, async () => {
    load();
    await signInAs('alice');
    damage();
    load();
    await button(SIGN_IN);
    assert.equal(holdsSignIn(), false);
    assert.equal(/alice/i.test(logged.join('\n')), false, 'the log names nobody');
    await signInAs('bob');
    assert.equal(getCurrentSession().userId, 'oid-bob');
  });
}

test('signing out removes everything before the pop-up opens, and a reload stays signed out', async () => {
  load();
  await signInAs('alice');
  let heldAtOpen;
  microsoft.onOpen = () => {
    heldAtOpen = holdsSignIn();
    return true;
  };
  await click('Sign out');
  const popup = await microsoft.popup(2);
  assert.equal(heldAtOpen, false, 'a pop-up starts with a copy of this storage');
  assert.ok(popup.pathname.endsWith('/logout'));
  await act(() => microsoft.finish(popup));
  assert.equal(stored().includes('alice'), false);
  load();
  await button(SIGN_IN);
  assert.equal(getCurrentSession(), null);
});

test('a blocked sign-out pop-up, or a renewal pop-up still open, keeps nobody signed in', async () => {
  load();
  await signInAs('alice');
  microsoft.onOpen = () => false;
  await click('Sign out');
  await screen.findByText(/signing out of Microsoft did not finish/);
  assert.equal(holdsSignIn(), false);

  microsoft.onOpen = () => true;
  await signInAs('alice');
  microsoft.renew = interactionRequired;
  const renewal = getApiBearerToken(true).catch((err) => err.name);
  await microsoft.popup(3);
  await click('Sign out');
  assert.equal(holdsSignIn(), false);
  await act(() => microsoft.finish(microsoft.popups[2], 'alice'));
  assert.equal(await renewal, 'SessionChangedError');
  load();
  await button(SIGN_IN);
});

test('a renewal pop-up finished after sign-out leaves nothing stored', async () => {
  load();
  await signInAs('alice');
  microsoft.renew = interactionRequired;
  const renewal = getApiBearerToken(true).catch((err) => err.name);
  const popup = await microsoft.popup(2);
  await click('Sign out');
  assert.equal(holdsSignIn(), false);
  await act(() => microsoft.finish(popup, 'alice'));
  assert.equal(await renewal, 'SessionChangedError');
  assert.equal(holdsSignIn(), false, 'MSAL stored the answer, and it was removed again');
});

test('a silent renewal finished after sign-out leaves nothing stored', async () => {
  load();
  await signInAs('alice');
  let answer;
  const renew = microsoft.renew;
  microsoft.renew = (name) => new Promise((resolve) => (answer = () => resolve(renew(name))));
  const renewal = getApiBearerToken(true).catch((err) => err.name);
  await waitFor(() => assert.ok(answer));
  await click('Sign out');
  answer();
  assert.equal(await renewal, 'SessionChangedError');
  assert.equal(holdsSignIn(), false);
});

test('an expired session is removed from the tab, so a reload does not bring it back', async () => {
  load();
  await signInAs('alice');
  answerList = () => json({ error: 'expired' }, 401);
  load();
  await screen.findByText(/Your session expired/);
  assert.equal(holdsSignIn(), false);
  assert.equal(await getApiBearerToken(), null);
  load();
  await button(SIGN_IN);
  assert.equal(shows(/Your session expired/), false);
  await click('Try the demo');
  load(navigations[0]);
  await screen.findByText(DEMO_LABEL);
});

test('the demo opens from a sign-in screen that has a sign-in stored, one waiting for the recipe service', async () => {
  load();
  let checking = false;
  await click(SIGN_IN);
  answerHealth = () => {
    checking = true;
    return new Promise(() => undefined);
  };
  await act(async () => microsoft.finish(await microsoft.popup(1), 'alice'));
  await waitFor(() => assert.ok(checking));
  assert.equal(holdsSignIn(), true);

  await click('Try the demo');
  assert.equal(holdsSignIn(), false);
  load(navigations[0]);
  await screen.findByText(DEMO_LABEL);
});

test('with a sign-in stored, the demo link opens the account and not the demo', async () => {
  load();
  await signInAs('alice');
  load('/?demo');
  await screen.findByText('Soup of alice');
  assert.equal(shows(DEMO_LABEL), false);
  assert.equal(window.location.search, '');
});

test('after signing out and in as somebody else, a reload shows only the second person', async () => {
  load();
  await signInAs('alice');
  await click('Sign out');
  await act(async () => microsoft.finish(await microsoft.popup(2)));
  await signInAs('bob');
  load();
  await screen.findByText('Soup of bob');
  assert.equal(holds('alice'), false);
  assert.equal(shows('Soup of alice'), false);
});

test('a given-up window finished by somebody else is neither stored nor resumed', async () => {
  const outcomes = [];
  const start = () => signInWithEntra().then((s) => outcomes.push(s.displayName), () => outcomes.push('refused'));
  // Three, because the third does not make MSAL end the wait for the second (signInAgainMsal.test.mjs).
  const first = start();
  await microsoft.popup(1);
  const second = start();
  const secondPopup = await microsoft.popup(2);
  await first;
  const third = start();
  const thirdPopup = await microsoft.popup(3);

  await microsoft.finish(secondPopup, 'alice');
  await second;
  assert.equal(holds('alice'), false, 'nobody is stored by a window that was given up');
  await microsoft.finish(thirdPopup, 'bob');
  await third;
  assert.deepEqual(outcomes, ['refused', 'refused', 'bob']);

  load();
  await screen.findByText('Soup of bob');
});

test('a given-up window finished late does not remove the same person, who has signed in since', async () => {
  const start = () => signInWithEntra().then((s) => s.displayName, () => 'refused');
  const first = start();
  await microsoft.popup(1);
  const second = start();
  const secondPopup = await microsoft.popup(2);
  await first;
  const third = start();
  await microsoft.finish(await microsoft.popup(3), 'alice');
  assert.equal(await third, 'alice');
  await microsoft.finish(secondPopup, 'alice');
  assert.equal(await second, 'refused');
  load();
  await screen.findByText('Soup of alice');
});

test('a renewal answered by another account is not stored, and a reload is still the first person', async () => {
  load();
  await signInAs('alice');
  const renew = microsoft.renew;
  microsoft.renew = interactionRequired;
  const renewal = getApiBearerToken(true).catch((err) => err.message);
  await act(async () => microsoft.finish(await microsoft.popup(2), 'bob'));
  assert.match(await renewal, /not the Microsoft account you are signed in with/);
  assert.equal(holds('bob'), false);
  microsoft.renew = renew;
  load();
  await screen.findByText('Soup of alice');
});

test('a reload during a renewal pop-up does not block the next one', async () => {
  load();
  await signInAs('alice');
  microsoft.renew = interactionRequired;
  void getApiBearerToken(true).catch(() => 'the page this belonged to is gone');
  await microsoft.popup(2);
  load();
  await screen.findByText('Soup of alice');
  const renewal = getApiBearerToken(true);
  await act(async () => microsoft.finish(await microsoft.popup(3), 'alice'));
  assert.equal((await renewal) === 'access-alice', true);
});

/** What this tab tells the others, and a way to be one of them. */
function otherTab() {
  const channel = new BroadcastChannel('recipe-vault.sign-out');
  const heard = [];
  channel.onmessage = ({ data }) => heard.push(data);
  return { heard, say: (data) => channel.postMessage(data) };
}

test('signing out tells the other tabs the random id of the sign-in, and nothing else', async () => {
  load();
  await signInAs('alice');
  const id = sessionStorage.getItem(SIGN_IN_ID_KEY);
  assert.match(id, /^[0-9a-f-]{36}$/);
  const other = otherTab();
  await click('Sign out');
  await waitFor(() => assert.equal(other.heard.length, 1));
  assert.equal(other.heard[0] === id, true);
  await act(async () => microsoft.finish(await microsoft.popup(2)));
  await signInAs('alice');
  assert.equal(sessionStorage.getItem(SIGN_IN_ID_KEY) === id, false, 'each sign-in has its own');
});

test('the other tabs are told after the pop-up opened, and also when it is blocked', async () => {
  const order = [];
  const { postMessage } = BroadcastChannel.prototype;
  BroadcastChannel.prototype.postMessage = function record(data) {
    if (this.name === 'recipe-vault.sign-out') order.push('told');
    return postMessage.call(this, data);
  };
  try {
    for (const opens of [true, false]) {
      load();
      microsoft.onOpen = () => true;
      await signInAs('alice');
      order.length = 0;
      microsoft.onOpen = () => {
        order.push('pop-up');
        return opens;
      };
      await click('Sign out');
      await waitFor(() => assert.ok(order.includes('told')));
      // Told first, a tab that this one opened would never hear it: Chromium drops the message.
      assert.deepEqual(order.slice(0, 2), ['pop-up', 'told']);
      if (opens) await act(() => microsoft.finish(microsoft.popups.at(-1)));
      await settle();
    }
  } finally {
    BroadcastChannel.prototype.postMessage = postMessage;
  }
});

test('a sign-out in a duplicate ends this tab, opens no pop-up here, and a reload stays signed out', async () => {
  load();
  await signInAs('alice');
  const other = otherTab();
  for (const notThisOne of ['another-sign-in', null, { id: 1 }]) other.say(notThisOne);
  await settle();
  assert.ok(shows('Soup of alice'), 'a separate sign-in is left alone');

  other.say(sessionStorage.getItem(SIGN_IN_ID_KEY));
  await screen.findByText(SIGNED_OUT_ELSEWHERE);
  assert.equal(shows('Soup of alice'), false);
  assert.equal(holdsSignIn(), false);
  assert.equal(await getApiBearerToken(), null);
  assert.equal(microsoft.popups.length, 1);
  load();
  await button(SIGN_IN);
});

test('a sign-out in a duplicate also stops a tab that is still loading', async () => {
  load();
  await signInAs('alice');
  let wake;
  answerHealth = () => new Promise((resolve) => (wake = () => resolve(json({ storage: 'cosmos' }))));
  load();
  await waitFor(() => assert.ok(wake));
  otherTab().say(sessionStorage.getItem(SIGN_IN_ID_KEY));
  await waitFor(() => assert.equal(holdsSignIn(), false));
  const lists = listTokens.length;
  await act(async () => wake());
  await button(SIGN_IN);
  assert.equal(getCurrentSession(), null);
  assert.equal(listTokens.length, lists, 'no list was loaded');
});

test('with sessionStorage blocked, sign-in lasts until the reload and sign-out still reaches Microsoft', async () => {
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    get() {
      throw new DOMException('blocked', 'SecurityError');
    },
  });
  // The app's own bare `sessionStorage` is this same getter in a browser.
  const bare = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      throw new DOMException('blocked', 'SecurityError');
    },
  });
  try {
    load();
    await signInAs('alice');
    await click('Sign out');
    const popup = await microsoft.popup(2);
    assert.ok(popup.pathname.endsWith('/logout'));
    await act(() => microsoft.finish(popup));
    assert.equal(screen.queryByRole('alert') === null, true);
    await signInAs('alice');
    load();
    await button(SIGN_IN);
  } finally {
    Object.defineProperty(globalThis, 'sessionStorage', bare);
  }
});
