// The password maker on the sign-in card: what is copied is what is shown, a hidden password is
// nowhere in the page, a refused copy leaves it ready to copy by hand, and only somebody who can
// make an account is offered one.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { inspect } from 'node:util';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { AuthScreen } from '../src/components/AuthScreen.tsx';
import { PasswordMaker } from '../src/components/PasswordMaker.tsx';

const noop = () => undefined;
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const LOGS = ['debug', 'error', 'info', 'log', 'warn'];
const realConsole = Object.fromEntries(LOGS.map((level) => [level, console[level]]));

let copied;
let logged;

beforeEach(() => {
  copied = [];
  logged = [];
  for (const level of LOGS) console[level] = (...args) => logged.push(args);
  setClipboard(async (value) => copied.push(value));
});
afterEach(() => {
  cleanup();
  Object.assign(console, realConsole);
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
  else delete navigator.clipboard;
});

function setClipboard(writeText) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: writeText && { writeText } });
}

const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const says = (words) => waitFor(() => assert.match(screen.getByRole('status').textContent, words));
const SECTION = 'New here? Make a strong password';
function openMaker() {
  render(h(PasswordMaker));
  click(SECTION);
}
/** Everything in the page: its text, its attributes, and what its fields hold. */
const page = () =>
  document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map((f) => f.value).join('\n');

test('Copy gives the password that Show shows, and a hidden one is nowhere in the page', async () => {
  openMaker();
  const atFirst = page();
  click('Copy');
  await says(/^Copied/);
  const [password] = copied;
  assert.equal(password.length, 16);
  assert.ok(!atFirst.includes(password), 'in the page before it was shown');
  assert.ok(!page().includes(password), 'in the page once it was copied');

  click('Show password');
  assert.ok(page().includes(password), 'the password shown is another one');
  click('Hide password');
  assert.ok(!page().includes(password), 'in the page after it was hidden again');
});

test('closed and opened again, it has the same password, hidden', async () => {
  openMaker();
  click('Copy');
  await says(/^Copied/);
  click('Show password');
  click(SECTION);
  assert.ok(screen.queryByRole('button', { name: 'Copy' }) === null, 'it did not close');
  assert.ok(!page().includes(copied[0]), 'in the page while closed');

  click(SECTION);
  assert.ok(!page().includes(copied[0]), 'on screen when opened again');
  click('Copy');
  await says(/^Copied/);
  assert.deepEqual(copied, [copied[0], copied[0]]);
});

test('New one replaces the password that is copied, and no longer says that it was copied', async () => {
  openMaker();
  click('Copy');
  await says(/^Copied/);
  click('New one');
  await says(/^New password made/);
  click('Copy');
  await says(/^Copied/);
  assert.equal(copied.length, 2);
  assert.notEqual(copied[1], copied[0]);

  // The browser may ask the person first: by the time it has copied, the password can be another one.
  let allow;
  setClipboard(() => new Promise((resolve) => (allow = resolve)));
  click('Copy');
  await waitFor(() => assert.ok(allow));
  click('New one');
  await act(async () => allow());
  await says(/^New password made/);
});

for (const [name, writeText] of [
  ['refused', async () => { throw new DOMException('no', 'NotAllowedError'); }],
  ['missing', undefined],
]) {
  test(`with the clipboard ${name}, the password is shown and selected, each time`, async () => {
    setClipboard(writeText);
    openMaker();
    // The second time it is on screen already, and must be selected all the same.
    for (const time of ['first', 'second']) {
      getSelection().removeAllRanges();
      click('Copy');
      await waitFor(() => assert.match(getSelection().toString(), /^\S{16}$/, `not selected the ${time} time`));
      await says(/did not allow copying/);
      assert.ok(screen.getByRole('button', { name: 'Hide password' }));
      const selected = getSelection().toString();
      assert.ok(screen.getByText(selected));
      assert.ok(!inspect(logged, { depth: 9 }).includes(selected), 'the password was logged');
    }
  });
}

test('it is offered only where an account can be made, and not to somebody still signed in', () => {
  const signIn = { signInWithEntra: noop, enterLocalPreview: noop, isSignInTimedOut: noop, openDemo: noop };
  const offers = (entraConfigured, stillSignedIn) => {
    render(
      h(AuthScreen, { storageMode: 'cosmos', signIn: { ...signIn, entraConfigured }, onAuthenticated: noop, stillSignedIn })
    );
    const expanded = screen.queryByRole('button', { name: SECTION })?.getAttribute('aria-expanded');
    const hasCopy = screen.queryByRole('button', { name: 'Copy' }) !== null;
    cleanup();
    if (expanded === undefined && !hasCopy) return 'none';
    return expanded === 'false' && !hasCopy ? 'closed' : 'open';
  };
  assert.deepEqual(
    [offers(true, null), offers(false, null), offers(true, { tryAgain: noop, signOut: noop })],
    ['closed', 'none', 'none']
  );
});
