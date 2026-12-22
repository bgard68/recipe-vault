// useSession in a DOM, with Entra configured and a fake MSAL client: the check that drops replies
// meant for an earlier session, the message for a Microsoft sign-out that failed, and a sign-in
// screen that does not wait for the API.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { App } from '../src/App.tsx';
import { replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { useSession } from '../src/hooks/useSession.ts';
import { account, fakeMsal, popupBlocked, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const SIGN_OUT_INCOMPLETE = /signing out of Microsoft did not finish/;

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
let healthChecks;
let answerHealth;
let logged;
let msal;
let restoreMsal;

const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  healthChecks = 0;
  answerHealth = async () => json({ storage: 'cosmos' });
  globalThis.fetch = async (url) => {
    if (!String(url).endsWith('/api/health')) return json({ recipes: [], storage: 'cosmos' });
    healthChecks += 1;
    return answerHealth();
  };
  // reportError writes here; kept so a test can check that a failure was logged.
  logged = [];
  console.error = (...args) => logged.push(args);
  msal = fakeMsal({
    loginPopup: () => tokenResult(ALICE),
    acquireTokenSilent: () => tokenResult(ALICE, 'silent'),
    logoutPopup: () => undefined,
  });
  restoreMsal = replaceMsalClientForTests(msal.create);
});
afterEach(() => {
  cleanup();
  restoreMsal();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
});

const noop = () => undefined;

async function renderSession() {
  const { result } = renderHook(() => useSession({ notify: noop }));
  await waitFor(() => assert.equal(result.current.authReady, true));
  return result;
}

async function signIn(result, who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  await act(async () => result.current.handleAuthenticated(await result.current.signIn.signInWithEntra()));
  assert.equal(result.current.session.displayName, who.name);
}

test('a check captured before sign-out is false afterwards', async () => {
  const result = await renderSession();
  await signIn(result, ALICE);
  const isCurrent = result.current.captureSession();
  assert.equal(isCurrent(), true);
  await act(() => result.current.endSession());
  assert.equal(isCurrent(), false);
});

test('a check captured in one sign-in is false after another sign-in', async () => {
  const result = await renderSession();
  await signIn(result, ALICE);
  const isCurrent = result.current.captureSession();
  await signIn(result, BOB);
  assert.equal(isCurrent(), false);
  assert.equal(result.current.captureSession()(), true);
});

test('a check stays true after a token refresh', async () => {
  const result = await renderSession();
  await signIn(result, ALICE);
  const isCurrent = result.current.captureSession();
  const before = result.current.session;
  await act(async () => result.current.onSessionUpdated(await result.current.refreshToken()));
  assert.notEqual(result.current.session, before, 'the refreshed session was set');
  assert.equal(isCurrent(), true);
});

test('a failed Microsoft sign-out is dropped once somebody has signed in again', async () => {
  let failSignOut;
  msal.script({ logoutPopup: () => new Promise((_resolve, reject) => (failSignOut = reject)) });
  const result = await renderSession();
  await signIn(result, ALICE);
  let signingOut;
  await act(async () => {
    signingOut = result.current.endSession();
  });
  await signIn(result, BOB);
  await act(async () => {
    failSignOut(popupBlocked());
    await signingOut;
  });
  assert.equal(result.current.alertMessage, null);
  assert.ok(logged.some(([context]) => String(context).includes('Sign out')), 'the failure is still logged');
});

test('the app shows a failed Microsoft sign-out on the sign-in screen', async () => {
  msal.script({
    logoutPopup: () => {
      throw popupBlocked();
    },
  });
  render(h(App));
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent, SIGN_OUT_INCOMPLETE);
  assert.ok(screen.getByRole('button', { name: /Sign In \/ Create Account/ }));
});

test('the sign-in screen shows while the health check is still unanswered', async () => {
  answerHealth = () => new Promise(noop);
  render(h(App));
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ });
  assert.equal(healthChecks, 1, 'one check was sent, to wake the API');
});

test('an unexpected error in the background check is logged and does not disturb sign-in', async () => {
  const bug = new Error('unexpected');
  answerHealth = async () => {
    throw bug;
  };
  const result = await renderSession();
  await waitFor(() => assert.ok(logged.some((args) => args.includes(bug))));
  assert.equal(result.current.alertMessage, null);
  assert.equal(result.current.session, null);
});
