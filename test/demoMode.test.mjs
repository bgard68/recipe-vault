// The public demo, in the real App with Entra configured and a fake MSAL client: how it opens and
// closes, that it sends nothing to the API or Microsoft (it only reads the public recipes, a request
// with nothing of the visitor's in it), that a real account always wins over the link, and that demo
// recipes and account recipes never mix.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { App } from '../src/App.tsx';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';
import { useSession } from '../src/hooks/useSession.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';

const ALICE = account('alice');
const DEMO_LABEL = 'Demo: saved only in this browser';
const DEMO_KEY = 'recipe-vault.recipes.v3.demo-user';
const SAMPLE = 'Smoky Tomato Shakshuka';
const SIGN_IN = /Sign In \/ Create Account/;

const realFetch = globalThis.fetch;
const realAssign = window.location.assign;
const realConsoleError = console.error;
let requests;
let answerList;
/** Accounts MSAL already holds when the page starts. */
let heldAccounts;
let navigations;
let msal;
let restoreMsal;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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

/** A page load's memory: nobody signed in, no token. The address and localStorage stay. */
function freshMemory() {
  restoreMsal?.();
  msal = fakeMsal({
    loginPopup: () => tokenResult(ALICE),
    acquireTokenSilent: () => tokenResult(ALICE, 'silent'),
    logoutPopup: () => undefined,
  });
  restoreMsal = replaceMsalClientForTests((config) => ({
    ...msal.create(config),
    getAllAccounts: () => heldAccounts,
  }));
}

function reload() {
  cleanup();
  freshMemory();
  render(h(App));
}

const goTo = (address) => window.history.replaceState(null, '', address);
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const storedTitles = () => JSON.parse(localStorage.getItem(DEMO_KEY)).map((r) => r.title);

async function openDemoPage() {
  goTo('/?demo');
  render(h(App));
  await screen.findByText(DEMO_LABEL);
  await screen.findByText(SAMPLE);
}

/**
 * True only for a plain read of the recipes the site's owner made public, or of one of their photos:
 * the same request for every visitor, with nothing of theirs in it.
 */
function isPublicRead({ url, method, headers, body, credentials }) {
  return (
    method === 'GET' &&
    // The whole address, so a query or another host is not let through.
    /^\/api\/public\/(recipes|photos\/[0-9a-f]{16})$/.test(url) &&
    body === undefined &&
    credentials !== 'include' &&
    headers.every((name) => name === 'accept')
  );
}

function assertNothingSent() {
  assert.deepEqual(requests.filter((r) => !isPublicRead(r)), [], 'the demo sent a request');
  assert.deepEqual(msal.calls, [], 'the demo called Microsoft');
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  goTo('/');
  requests = [];
  heldAccounts = [];
  navigations = [];
  answerList = () => json({ recipes: [recipe('Account Soup', 'oid-alice')], storage: 'cosmos', etags: {}, continuationToken: null });
  globalThis.fetch = async (url, init) => {
    requests.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: [...new Headers(init?.headers).keys()],
      body: init?.body ?? undefined,
      credentials: init?.credentials,
    });
    return String(url).endsWith('/api/health') ? json({ storage: 'cosmos' }) : answerList();
  };
  window.location.assign = (url) => navigations.push(url);
  freshMemory();
});
afterEach(() => {
  cleanup();
  restoreMsal();
  restoreMsal = undefined;
  globalThis.fetch = realFetch;
  window.location.assign = realAssign;
  console.error = realConsoleError;
});

test('the sign-in screen offers the demo, says where its recipes go, and links the legal pages', async () => {
  render(h(App));
  const demo = await screen.findByRole('button', { name: 'Try the demo' });
  assert.ok(button(SIGN_IN).compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING, 'below Sign In');
  assert.ok(screen.getByText('No account needed. Demo recipes are saved only in this browser.'));
  assert.equal(screen.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href'), '/privacy.html');
  assert.equal(screen.getByRole('link', { name: 'Terms of Use' }).getAttribute('href'), '/terms.html');
  // The button only loads the demo link: the demo itself always starts from a fresh page.
  fireEvent.click(demo);
  assert.deepEqual(navigations, ['/?demo']);
  assert.equal(getCurrentSession(), null);
});

test('nothing is sent from the link through create, edit, import, delete-all and leaving', async () => {
  await openDemoPage();

  click('New Recipe');
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Demo Stew' } });
  fireEvent.submit(document.querySelector('form'));
  await waitFor(() => assert.ok(storedTitles().includes('Demo Stew')));

  fireEvent.click(await screen.findByText('Demo Stew'));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit recipe' }));
  await waitFor(() => assert.equal(document.querySelector('input[name="title"]').value, 'Demo Stew'));
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Better Stew' } });
  fireEvent.submit(document.querySelector('form'));
  await waitFor(() => assert.ok(storedTitles().includes('Better Stew')));
  assert.ok(!storedTitles().includes('Demo Stew'));

  const file = new File([JSON.stringify([{ title: 'Imported Pie' }])], 'backup.json', { type: 'application/json' });
  fireEvent.change(screen.getByLabelText('Recipe JSON file to import'), { target: { files: [file] } });
  await waitFor(() => assert.ok(storedTitles().includes('Imported Pie')));
  await screen.findByText('Imported Pie');

  click('Account');
  click(/Delete My Demo Data/);
  fireEvent.click(await screen.findByRole('checkbox', { name: /^Recipes/ }));
  fireEvent.change(await screen.findByRole('textbox', { name: /DELETE/ }), { target: { value: 'DELETE' } });
  await waitFor(() => assert.equal(document.querySelector('.modal-panel button[type="submit"]').disabled, false));
  fireEvent.submit(document.querySelector('.modal-panel form'));
  await waitFor(() => assert.deepEqual(storedTitles(), []));

  click('Leave demo');
  await screen.findByRole('button', { name: SIGN_IN });
  assertNothingSent();
});

test('a reload stays in the demo with its recipes', async () => {
  await openDemoPage();
  localStorage.setItem(DEMO_KEY, JSON.stringify([recipe('Kept Curry', 'demo-user')]));
  reload();
  await screen.findByText('Kept Curry');
  assert.ok(screen.getByText(DEMO_LABEL));
  assertNothingSent();
});

test('leaving removes only demo from the address, so a reload stays on the sign-in screen', async () => {
  goTo('/?a=1&demo=x&b=2#part');
  render(h(App));
  await screen.findByText(DEMO_LABEL);
  click('Sign in');
  await screen.findByRole('button', { name: SIGN_IN });
  assert.equal(window.location.search + window.location.hash, '?a=1&b=2#part');
  assert.equal(getCurrentSession(), null);
  assert.equal(screen.queryByRole('alert'), null);
  assert.deepEqual(msal.callsTo('logoutPopup'), []);
  reload();
  await screen.findByRole('button', { name: SIGN_IN });
  assert.equal(screen.queryByText(DEMO_LABEL), null);
});

test('leaving works when the browser blocks sessionStorage', async () => {
  await openDemoPage();
  const original = Storage.prototype.removeItem;
  Storage.prototype.removeItem = () => {
    throw new DOMException('blocked', 'SecurityError');
  };
  try {
    click('Leave demo');
    await screen.findByRole('button', { name: SIGN_IN });
    await waitFor(() => assert.equal(window.location.search, ''));
    assert.equal(screen.queryByRole('alert'), null);
  } finally {
    Storage.prototype.removeItem = original;
  }
});

test('only the exact demo parameter opens the demo, and its value is never shown', async () => {
  for (const address of ['/?Demo', '/?demos', '/?x=demo', '/demo', '/#demo']) {
    goTo(address);
    reload();
    await screen.findByRole('button', { name: SIGN_IN });
    assert.equal(screen.queryByText(DEMO_LABEL), null, address);
  }
  goTo('/?demo=%3Cimg%20src%3Dx%3Ezebra');
  reload();
  await screen.findByText(DEMO_LABEL);
  assert.ok(!document.body.innerHTML.includes('zebra'));
});

test('the header, account dialog and footer claim no account and no cloud', async () => {
  await openDemoPage();
  click('Account');
  await screen.findByRole('dialog', { name: 'You Are Using the Demo' });
  const shown = [document.querySelector('header'), document.querySelector('footer'), screen.getByRole('dialog')];
  for (const part of shown) {
    // Tooltips and icons included, so the markup is searched, not only the text.
    assert.doesNotMatch(part.outerHTML, /microsoft|\bentra\b|azure|cosmos|cloud|token|sign out/i);
  }
  assert.equal(document.querySelector('footer a[href="/privacy.html"]').target, '_blank');
  assert.ok(document.querySelector('footer a[href="/terms.html"]'));
  click('Leave Demo and Sign In');
  await screen.findByRole('button', { name: SIGN_IN });
});

test('a Microsoft account found at start-up wins over the link, which is removed', async () => {
  heldAccounts = [ALICE];
  goTo('/?demo');
  render(h(App));
  await screen.findByText('Account Soup');
  assert.equal(screen.queryByText(DEMO_LABEL), null);
  assert.equal(getCurrentSession().provider, 'entra-external-id');
  assert.equal(window.location.search, '');
  assert.equal(localStorage.getItem(DEMO_KEY), null);
});

test('signing in after the demo shows only the account recipes and uploads nothing', async () => {
  await openDemoPage();
  const before = localStorage.getItem(DEMO_KEY);
  click('Sign in');
  fireEvent.click(await screen.findByRole('button', { name: SIGN_IN }));
  await screen.findByText('Account Soup');
  assert.equal(screen.queryByText(SAMPLE), null);
  assert.equal(screen.queryByText(DEMO_LABEL), null);
  assert.deepEqual([...new Set(requests.map((r) => r.method))], ['GET']);
  assert.equal(localStorage.getItem(DEMO_KEY), before);
  // The real sign-out still reaches Microsoft, and the demo then shows none of that account.
  click('Sign out');
  await screen.findByRole('button', { name: 'Try the demo' });
  await waitFor(() => assert.equal(msal.callsTo('logoutPopup').length, 1));
  goTo('/?demo');
  reload();
  await screen.findByText(SAMPLE);
  assert.equal(screen.queryByText('Account Soup'), null);
});

test('the demo reads no other list kept in this browser', async () => {
  for (const id of ['local-preview-user', 'local-dev-user', 'oid-alice']) {
    localStorage.setItem(`recipe-vault.recipes.v3.${id}`, JSON.stringify([recipe(`Secret of ${id}`, id)]));
  }
  await openDemoPage();
  assert.equal(screen.queryByText(/Secret of/), null);
});

test('after an expired sign-in the demo opens only by a page load, which drops the old account', async () => {
  console.error = () => undefined; // The 401 is logged by design.
  answerList = () => json({ error: 'expired' }, 401);
  render(h(App));
  fireEvent.click(await screen.findByRole('button', { name: SIGN_IN }));
  await screen.findByText(/Your session expired/);
  assert.equal(await getApiBearerToken(), null, 'the old account is gone');
  click('Try the demo');
  assert.deepEqual(navigations, ['/?demo']);
  assert.equal(screen.queryByText(DEMO_LABEL), null, 'no demo beside the old account');
});

test('a demo session has no token and stays on browser storage whatever is asked of it', async () => {
  goTo('/?demo');
  const { result } = renderHook(() => useSession({ notify: () => undefined }));
  await waitFor(() => assert.equal(result.current.isDemo, true));
  assert.equal(result.current.session.storage, 'browser-local');
  assert.equal(result.current.session.tokenExpiresAt, null);
  assert.equal(await getApiBearerToken(true), null);
  await act(async () => {
    await result.current.refreshToken();
    result.current.setStorageMode('cosmos');
  });
  assert.equal(result.current.storageMode, 'browser-local');
  assertNothingSent();
});
