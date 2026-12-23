// An email address in the account window: where it may break, that its text stays the same address, and
// that nothing in it becomes markup. The DOM here has no layout, so the breaks are read from the <wbr>s.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { EmailAddress } from '../src/components/EmailAddress.tsx';
import { SecurityModal } from '../src/components/SecurityModal.tsx';
import { readRules, styleOf } from './support/stylesheet.mjs';

const ACCOUNT = 'someone.with.a.long.name@mail.example.com';
const CONTACT = 'contact+rv@example.com';
const SESSION = {
  userId: 'user-id-one',
  email: ACCOUNT,
  displayName: 'Name One',
  provider: 'entra-external-id',
  storage: 'cosmos',
  tokenExpiresAt: null,
};
const noop = () => undefined;
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ storage: 'cosmos', user: { userId: SESSION.userId }, contactEmail: CONTACT }), {
      headers: { 'Content-Type': 'application/json' },
    });
  setCurrentSession(SESSION);
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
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
/** The element's text with a | wherever it may break. Anything but text and <wbr> is shown as its tag. */
const withBreaks = (element) =>
  [...element.childNodes]
    .map((node) => (node.nodeType === Node.TEXT_NODE ? node.data : node.nodeName === 'WBR' ? '|' : `<${node.nodeName}>`))
    .join('');
const emailBox = () => screen.getByText('Email').nextElementSibling;

test('the account email may break after the @ and each dot, and its text is still the address', () => {
  open();
  assert.equal(withBreaks(emailBox()), 'someone.|with.|a.|long.|name@|mail.|example.|com');
  assert.equal(emailBox().textContent, ACCOUNT);
});

test('the contact address breaks at the same places', async () => {
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Show Contact Email' }));
  const address = await screen.findByText(CONTACT);
  assert.equal(withBreaks(address), 'contact+rv@|example.|com');
  assert.equal(address.textContent, CONTACT);
});

test('an account without an email still shows a dash', () => {
  open({ ...SESSION, email: '' });
  assert.equal(withBreaks(emailBox()), '—');
});

test('a part that is too long by itself may still break anywhere, so nothing leaves the screen', () => {
  assert.equal(styleOf(readRules('styles.css'), '.stat-box > div')['overflow-wrap'], 'anywhere');
  assert.equal(styleOf(readRules('share.css'), '.share-strong')['overflow-wrap'], 'anywhere');
});

for (const address of [
  '<img src=x onerror=alert(1)>@example.com',
  '"<b>a</b>"@example.com',
  '..a..b@@c.',
  'no-at-sign',
  '@',
  'ü.ñ@例え.jp',
  'two\nlines@example.com',
]) {
  test(`any text is shown as it is, and never as markup: ${JSON.stringify(address)}`, () => {
    const { container } = render(h(EmailAddress, { address }));
    assert.equal(container.textContent, address);
    const elements = [...container.querySelectorAll('*')].map((el) => el.nodeName);
    assert.deepEqual(elements.filter((name) => name !== 'WBR'), []);
  });
}
