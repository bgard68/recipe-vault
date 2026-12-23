// The contact email in the account window, against a scripted API: it is asked for only after a
// click, checked before it is put in a link, and the links say nothing about the user.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { SecurityModal } from '../src/components/SecurityModal.tsx';

const CONTACT = 'contact+rv@example.com';
const SESSION = {
  userId: 'user-id-one',
  email: 'one@example.com',
  displayName: 'Name One',
  provider: 'entra-external-id',
  storage: 'cosmos',
  tokenExpiresAt: null,
};
const noop = () => undefined;
const realFetch = globalThis.fetch;
const realError = console.error;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const me = (more) => json(200, { storage: 'cosmos', user: { userId: SESSION.userId }, ...more });

let sent;
let answer;

beforeEach(() => {
  sent = [];
  answer = () => me({ contactEmail: CONTACT });
  console.error = noop; // Failures are logged by design.
  globalThis.fetch = async (url, init) => {
    sent.push(`${init.method} ${url}`);
    return answer();
  };
  setCurrentSession(SESSION);
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  console.error = realError;
});

const open = (session = SESSION) =>
  render(
    h(SecurityModal, {
      session,
      onClose: noop,
      onRefreshToken: async () => null,
      onSessionUpdated: noop,
      onSignOut: noop,
      onDeleteAllData: noop,
    })
  );
const press = (name) => {
  const button = screen.getByRole('button', { name });
  button.focus();
  fireEvent.click(button);
};
const mailLinks = () => [...document.querySelectorAll('a[href^="mailto:"]')].map((a) => a.getAttribute('href'));

test('the address is asked for only after a click, and then has the focus', async () => {
  open();
  assert.deepEqual(sent, []);
  assert.equal(document.body.textContent.includes(CONTACT), false);

  press('Show Contact Email');
  await screen.findByText(CONTACT);
  assert.deepEqual(sent, ['GET /api/auth/me']);
  // Compared to true here and below: a failed assert.equal on an element takes minutes to print it.
  assert.equal(document.activeElement === screen.getByRole('group', { name: 'Contact' }), true);
});

test('the email links have a fitting subject, are encoded and say nothing about the user', async () => {
  open();
  press('Show Contact Email');
  const deletion = (await screen.findByRole('link', { name: 'Ask to Delete My Account' })).getAttribute('href');
  const question = screen.getByRole('link', { name: 'Ask About Privacy' }).getAttribute('href');

  assert.ok(deletion.startsWith('mailto:contact%2Brv@example.com?'), deletion);
  const fields = new URL(deletion).searchParams;
  assert.deepEqual([...fields.keys()], ['subject', 'body']);
  assert.equal(fields.get('subject'), 'Delete my RecipeVault account');
  assert.match(fields.get('body'), /^Please delete my RecipeVault account\.\r\n\r\nThe email address I sign in with: $/);
  assert.equal(new URL(question).searchParams.get('subject'), 'RecipeVault privacy question');
  for (const link of [deletion, question]) {
    for (const personal of [SESSION.userId, SESSION.email, SESSION.displayName]) {
      assert.equal(decodeURIComponent(link).includes(personal), false, `${personal} is in ${link}`);
    }
  }
});

test('without an address it says so and points to the privacy page', async () => {
  answer = () => me();
  open();
  press('Show Contact Email');
  await screen.findByText(/There is no contact email right now/);
  assert.equal(screen.getByRole('link', { name: 'privacy page' }).getAttribute('href'), '/privacy.html');
  assert.deepEqual(mailLinks(), []);
});

for (const hostile of [
  'a@example.com?bcc=b@example.com',
  'a@example.com,b@example.com',
  'a@example.com\r\nBcc: b@example.com',
  'javascript:alert(1)',
  '<b>a@example.com</b>',
  { toString: 'a@example.com' },
]) {
  test(`an address that is not plain is not shown: ${JSON.stringify(hostile)}`, async () => {
    answer = () => me({ contactEmail: hostile });
    open();
    press('Show Contact Email');
    assert.match((await screen.findByRole('alert')).textContent, /^We could not get the contact email\./);
    assert.deepEqual(mailLinks(), []);
    assert.equal(document.body.textContent.includes('a@example.com'), false);
  });
}

test('after a failure it can be tried again, and does not say that there is no address', async () => {
  answer = () => json(400, { error: 'No.' });
  open();
  press('Show Contact Email');
  await screen.findByRole('alert');
  assert.equal(screen.queryByText(/There is no contact email/) === null, true);

  answer = () => me({ contactEmail: CONTACT });
  press('Try Again');
  await screen.findByText(CONTACT);
  assert.equal(screen.queryByRole('alert') === null, true);
});

test('while it loads a second press sends nothing, and an answer after sign-out is dropped', async () => {
  let resolve;
  answer = () => new Promise((r) => (resolve = r));
  open();
  press('Show Contact Email');
  await waitFor(() => assert.equal(sent.length, 1));
  press('Loading…');
  setCurrentSession(null);
  await act(async () => resolve(me({ contactEmail: CONTACT })));
  assert.equal(sent.length, 1);
  assert.equal(document.body.textContent.includes(CONTACT), false);
});

test('a local preview has no account to delete, so it has no contact card', () => {
  open({ ...SESSION, provider: 'local-preview', storage: 'browser-local' });
  assert.equal(screen.queryByRole('button', { name: 'Show Contact Email' }) === null, true);
});

test('the privacy page names the buttons as the app does, and sends nobody to a public page to delete an account', async () => {
  open();
  const page = new DOMParser().parseFromString(
    readFileSync(new URL('../privacy.html', import.meta.url), 'utf8').replace(/<link\b[^>]*>/g, ''),
    'text/html'
  );
  const heading = [...page.querySelectorAll('h2')].find((el) => el.textContent === 'Deleting your whole account');
  const text = heading.nextElementSibling.textContent.replace(/\s+/g, ' ');
  assert.ok(text.includes(`“${screen.getByRole('button', { name: 'Show Contact Email' }).textContent.trim()}”`), text);
  press('Show Contact Email');
  const ask = await screen.findByRole('link', { name: 'Ask to Delete My Account' });
  assert.ok(text.includes(`“${ask.textContent.trim()}”`), text);
  assert.doesNotMatch(text, /issue/i);
});
