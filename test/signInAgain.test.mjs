// The sign-in screen of the real App over a fake MSAL client: a way out of a Microsoft window that
// was closed, a given-up window that can sign nobody in, words for a cook, and an account window
// whose sign-in time follows the renewals the API layer makes. The clock is the test's own.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { AuthError } from '@azure/msal-browser';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests, signInWithEntra, signOutOfEntra } from '../src/api/authEntra.ts';
import { getCurrentSession, updateCurrentSession } from '../src/api/authSessionStore.ts';
import { App } from '../src/App.tsx';
import { AuthScreen } from '../src/components/AuthScreen.tsx';
import { useSession } from '../src/hooks/useSession.ts';
import { account, fakeMsal, popupBlocked, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const DEVELOPER_WORDS = /Cosmos|JWKS|RS256|OIDC|Entra|partition|TTL|MFA|Graph|userId|token/i;
const noop = () => undefined;

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
/** One for each Microsoft window opened, oldest first: `answer` and `fail` end its wait. */
let windows;
let health;
let msal;
let restoreMsal;
let logged;

const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  windows = [];
  logged = [];
  health = async () => json({ storage: 'cosmos' });
  console.error = (...args) => logged.push(args);
  globalThis.fetch = async (url) =>
    String(url).endsWith('/api/health')
      ? health()
      : json({ recipes: [], etags: {}, storage: 'cosmos', continuationToken: null });
  msal = fakeMsal({
    loginPopup: () => new Promise((answer, fail) => windows.push({ answer, fail })),
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: noop,
  });
  restoreMsal = replaceMsalClientForTests(msal.create);
});
afterEach(() => {
  cleanup();
  restoreMsal();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
});

const button = (name) => screen.queryByRole('button', { name });
const isThere = (name) => button(name) !== null;
const settle = (work = noop) =>
  act(async () => {
    await work();
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  });

/** The sign-in screen with a Microsoft window open, on a clock that only `t.mock.timers.tick` moves. */
async function openWindow(t) {
  render(h(App));
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  button(/Sign In/).focus();
  await settle(() => fireEvent.click(button(/Sign In/)));
  assert.equal(windows.length, 1);
}
const wait = (t, ms) => settle(() => t.mock.timers.tick(ms));
const startAgain = () => settle(() => fireEvent.click(button('Start again')));

test('after a moment the page says what to do about a closed window, and offers to start again', async (t) => {
  await openWindow(t);
  await wait(t, 4999);
  assert.equal(isThere('Start again'), false);
  await wait(t, 1);
  assert.match(screen.getByRole('status').textContent, /If you closed it or cannot find it, start again\./);
  await startAgain();
  assert.equal(windows.length, 2);
  assert.ok(msal.callsTo('loginPopup').every(({ request }) => request.overrideInteractionInProgress === true));

  // MSAL ends the first wait. That is not a failure to show.
  await settle(() => windows[0].fail(new AuthError('interaction_in_progress_cancelled', 'test')));
  assert.equal(screen.queryByRole('alert') === null, true);
  assert.equal(button('Signing in…').disabled, true);

  await settle(() => windows[1].answer(tokenResult(BOB)));
  assert.equal(getCurrentSession().userId, 'oid-bob');
  assert.ok(isThere('Account'), 'the app is open');
});

test('pressing Start again twice opens one window, and the button keeps the focus', async (t) => {
  await openWindow(t);
  await wait(t, 5000);
  button('Start again').focus();
  await startAgain();
  await startAgain();
  assert.equal(windows.length, 2);
  assert.equal(document.activeElement.textContent, 'Start again');
  assert.equal(button('Start again').getAttribute('aria-disabled'), 'true');
  // The second window can be closed as well.
  await wait(t, 5000);
  await startAgain();
  assert.equal(windows.length, 3);
});

test('a given-up window that is finished after all signs nobody in', async (t) => {
  await openWindow(t);
  await wait(t, 5000);
  await startAgain();
  await settle(() => windows[0].answer(tokenResult(ALICE)));
  assert.equal(getCurrentSession(), null);
  assert.equal(await getApiBearerToken(), null);
  assert.ok(isThere('Signing in…'), 'the new window is still waited for');

  await settle(() => windows[1].answer(tokenResult(BOB)));
  assert.equal(getCurrentSession().userId, 'oid-bob');
});

test('a given-up window finished after the new one leaves the new session alone', async (t) => {
  await openWindow(t);
  await wait(t, 5000);
  await startAgain();
  await settle(() => windows[1].answer(tokenResult(BOB)));
  const bobs = getCurrentSession();
  await settle(() => windows[0].answer(tokenResult(ALICE)));
  assert.equal(getCurrentSession(), bobs);
  assert.equal(await getApiBearerToken(), 'access-bob-silent');
});

test('a given-up sign-in still waiting for the recipe service signs nobody in either', async () => {
  let answerHealth;
  health = () => new Promise((resolve) => (answerHealth = () => resolve(json({ storage: 'cosmos' }))));
  const first = signInWithEntra();
  await settle();
  await settle(() => windows[0].answer(tokenResult(ALICE)));
  const answerFirst = answerHealth;
  const second = signInWithEntra();
  await settle();
  answerFirst();
  await assert.rejects(first, /replaced by a newer one/);
  assert.equal(getCurrentSession(), null);
  windows[1].answer(tokenResult(BOB));
  await settle();
  answerHealth();
  assert.equal((await second).userId, 'oid-bob');
  await signOutOfEntra();
});

test('once Microsoft has answered, there is no window left to start again', async (t) => {
  await openWindow(t);
  health = () => new Promise(noop);
  await wait(t, 5000);
  assert.ok(isThere('Start again'));
  await settle(() => windows[0].answer(tokenResult(ALICE)));
  assert.equal(isThere('Start again'), false);
  await wait(t, 10_000);
  assert.equal(isThere('Start again'), false);
});

test('when the new window fails, the reason is shown and the Sign In button has the focus', async (t) => {
  await openWindow(t);
  await wait(t, 5000);
  button('Start again').focus();
  await startAgain();
  await settle(() => windows[1].fail(popupBlocked()));
  assert.ok(screen.getByRole('alert'));
  assert.equal(isThere('Start again'), false);
  assert.equal(document.activeElement === button(/Sign In/), true);
});

test('the sign-in page speaks to a cook, and says what the app does', () => {
  const signIn = { entraConfigured: true, signInWithEntra: noop, enterLocalPreview: noop, isSignInTimedOut: noop, openDemo: noop };
  render(h(AuthScreen, { storageMode: 'cosmos', signIn, onAuthenticated: noop }));
  const benefits = screen.getAllByRole('listitem').map((li) => li.textContent);
  for (const fact of [/paste/, /Plan your meals/, /shopping list/, /Share a recipe with a link/, /private to your account/]) {
    assert.ok(benefits.some((text) => fact.test(text)), `nothing says ${fact}`);
  }
  assert.doesNotMatch(document.body.textContent, DEVELOPER_WORDS);
});

/** What the account window says about how long the sign-in is good for. */
const timeLeft = () => screen.getByText('Sign-In Good For').nextSibling.textContent;
const inMinutes = (minutes) => new Date(Date.now() + minutes * 60_000 + 500);

async function openAccountAs(who, expiresOn) {
  render(h(App));
  msal.script({ loginPopup: () => ({ ...tokenResult(who), expiresOn }) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  msal.script({ acquireTokenSilent: () => ({ ...tokenResult(who, 'silent'), expiresOn }) });
  fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
}

test('the account window follows a renewal made by an ordinary request', async () => {
  await openAccountAs(ALICE, inMinutes(5));
  await waitFor(() => assert.match(timeLeft(), /^(5m 00|4m \d\d)s$/));
  msal.script({ acquireTokenSilent: () => ({ ...tokenResult(ALICE, 'renewed'), expiresOn: inMinutes(60) }) });
  await act(async () => getApiBearerToken());
  assert.match(timeLeft(), /^(60m 00|59m \d\d)s$/);
  assert.doesNotMatch(screen.getByRole('dialog').textContent, DEVELOPER_WORDS);
});

test('a sign-in past its time says that it renews, not zero', async () => {
  await openAccountAs(ALICE, inMinutes(-1));
  assert.equal(timeLeft(), 'Renews on next use');
});

test('a renewal reported after the session ended does not bring it back', async () => {
  const { result } = renderHook(() => useSession({ notify: noop }));
  await waitFor(() => assert.equal(result.current.authReady, true));
  msal.script({ loginPopup: () => tokenResult(ALICE) });
  await act(async () => result.current.handleAuthenticated(await result.current.signIn.signInWithEntra()));
  const alices = result.current.session;
  await act(() => result.current.endSession());
  act(() => updateCurrentSession({ ...alices, tokenExpiresAt: '2031-01-01T00:00:00.000Z' }));
  assert.equal(result.current.session, null);
});
