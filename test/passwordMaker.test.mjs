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

// What moves the eyes is signIn.css, which no test here runs: these are the things it needs from the page.
test('the chef has both pairs of eyes in the page, and only a class says which one is seen', () => {
  openMaker();
  const face = document.querySelector('.chef-face');
  const drawn = () => {
    assert.equal(document.querySelector('.chef-face'), face, 'the face was drawn anew, so nothing can move');
    assert.equal(face.getAttribute('aria-hidden'), 'true');
    assert.equal(face.textContent, '');
    assert.equal(face.querySelectorAll('.chef-open > .chef-gaze > ellipse.chef-eye').length, 2);
    assert.equal(face.querySelectorAll('.chef-open > path.chef-brows').length, 1);
    assert.equal(face.querySelectorAll(':scope > path.chef-shut').length, 1);
    assert.equal(screen.getAllByRole('status').length, 1);
    return face.classList.contains('is-looking');
  };
  assert.equal(drawn(), false, 'it starts with the eyes open');

  click('Show password');
  assert.equal(drawn(), true, 'the eyes stay shut while the password is shown');
  click('Hide password');
  assert.equal(drawn(), false, 'the eyes stay open while the password is hidden');

  // Opened again, the password is hidden, and so are the eyes, on a new face that has nothing to move from.
  click('Show password');
  click(SECTION);
  click(SECTION);
  assert.ok(screen.getByRole('button', { name: 'Show password' }));
  assert.equal(document.querySelector('.chef-face').classList.contains('is-looking'), false);
});

const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%*-_=+?,';
const ONE_COMMA = 'kT7=pXw3Rm,hY9cB';
const TWO_COMMAS = 'kT7,pXw3Rm,hY9cB';
/** The browser's random numbers are the ones these passwords are made of, one password after the other. */
function makes(t, ...passwords) {
  const waiting = [...passwords.join('')].map((character) => ALPHABET.indexOf(character));
  t.mock.method(crypto, 'getRandomValues', (numbers) => {
    numbers[0] = waiting.shift();
    return numbers;
  });
}
const note = () => document.querySelector('.password-box .password-note');
const shownPassword = () => document.querySelector('.password-box .password-text');

test('a shown password has a note about its comma under it, which is no message and is never copied', async (t) => {
  makes(t, ONE_COMMA, TWO_COMMAS);
  openMaker();
  assert.equal(note(), null, 'the note is there while the password is hidden');
  assert.ok(!page().includes('part of it'));

  click('Show password');
  assert.equal(shownPassword().textContent, ONE_COMMA);
  assert.equal(note().textContent, 'The comma is part of it.');
  // Read after the password, and outside it.
  assert.equal(note().previousElementSibling, shownPassword());
  assert.equal(note().closest('[role], [aria-live]'), null, 'the note is announced as a message');
  assert.equal(screen.getAllByRole('status').length, 1);
  click('Copy');
  await says(/^Copied/);
  assert.deepEqual(copied, [ONE_COMMA]);

  click('New one');
  assert.equal(shownPassword().textContent, TWO_COMMAS);
  assert.equal(note().textContent, 'Every comma is part of it.');
  assert.equal(screen.getAllByRole('status').length, 1);
  click('Copy');
  await says(/^Copied/);
  assert.deepEqual(copied, [ONE_COMMA, TWO_COMMAS]);

  click('Hide password');
  assert.equal(note(), null, 'the note stays when the password is hidden again');
});

test('a refused copy selects the password without the note under it', async (t) => {
  makes(t, TWO_COMMAS);
  setClipboard(undefined);
  openMaker();
  click('Copy');
  await waitFor(() => assert.equal(getSelection().toString(), TWO_COMMAS));
  assert.equal(note().textContent, 'Every comma is part of it.');
  assert.equal(screen.getAllByRole('status').length, 1);
});

// As far as this page can tell: the places a page keeps things in, and the ways it sends them.
test('a password that is made, shown, copied and replaced is stored nowhere, sent nowhere and not logged', async (t) => {
  makes(t, ONE_COMMA, TWO_COMMAS);
  localStorage.clear();
  sessionStorage.clear();
  const called = () => {
    throw new Error('the page sent something');
  };
  const sending = [
    t.mock.method(globalThis, 'fetch', called),
    t.mock.method(XMLHttpRequest.prototype, 'open', called),
    t.mock.method(XMLHttpRequest.prototype, 'send', called),
    t.mock.method(navigator, 'sendBeacon', called),
  ];
  const kept = () => ({ url: location.href, visits: history.length, cookie: document.cookie });
  const before = kept();

  openMaker();
  click('Show password');
  click('Copy');
  await says(/^Copied/);
  click('New one');
  await says(/^New password made/);
  click('Copy');
  await says(/^Copied/);
  click('Hide password');
  assert.deepEqual(copied, [ONE_COMMA, TWO_COMMAS]);

  assert.deepEqual([localStorage.length, sessionStorage.length], [0, 0]);
  assert.deepEqual(sending.map((spy) => spy.mock.callCount()), [0, 0, 0, 0]);
  assert.deepEqual(kept(), before);
  const said = inspect(logged, { depth: 9 });
  for (const password of copied) assert.ok(!said.includes(password), 'the password was logged');
});

test('a shown password is hidden when the page is, and kept: not when the window only loses the focus', async (t) => {
  let state = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  t.after(() => delete document.visibilityState);
  const pageBecomes = (next) => {
    state = next;
    fireEvent(document, new Event('visibilitychange'));
  };
  const listening = [t.mock.method(document, 'addEventListener'), t.mock.method(document, 'removeEventListener')];
  const forThePage = (spy) =>
    spy.mock.calls.filter((call) => call.arguments[0] === 'visibilitychange').map((call) => call.arguments[1]);
  makes(t, ONE_COMMA);
  render(h(PasswordMaker));

  // Closed, there is nothing to hide.
  pageBecomes('hidden');
  pageBecomes('visible');
  assert.equal(screen.getByRole('button', { name: SECTION }).getAttribute('aria-expanded'), 'false');
  assert.equal(screen.queryByRole('button', { name: 'Copy' }), null);

  click(SECTION);
  click('Show password');
  pageBecomes('visible');
  fireEvent.blur(window);
  assert.equal(shownPassword().textContent, ONE_COMMA, 'hidden while the page is still to be seen');
  assert.ok(screen.getByRole('button', { name: 'Hide password' }));

  pageBecomes('hidden');
  assert.ok(!page().includes(ONE_COMMA), 'in the page while the page is hidden');
  assert.ok(screen.getByRole('button', { name: 'Show password' }));
  assert.equal(document.querySelector('.chef-face').classList.contains('is-looking'), false);
  assert.equal(note(), null);
  pageBecomes('visible');
  assert.ok(!page().includes(ONE_COMMA), 'shown again without being asked');

  click('Copy');
  await says(/^Copied/);
  assert.deepEqual(copied, [ONE_COMMA]);
  click('Show password');
  assert.equal(shownPassword().textContent, ONE_COMMA);

  cleanup();
  const [added, removed] = listening.map(forThePage);
  assert.equal(added.length, 1);
  assert.deepEqual(removed, added, 'the page is still listened to once the maker is gone');
});

const NO_PASSWORD = "This browser could not make a password. Choose your own on Microsoft's page.";
/** A random source that fails in this way until `works()` is called, and then gives these passwords. */
function failsFirst(t, fail, ...passwords) {
  const waiting = [...passwords.join('')].map((character) => ALPHABET.indexOf(character));
  let failing = true;
  t.mock.method(crypto, 'getRandomValues', (numbers) => {
    if (failing) return fail(numbers);
    numbers[0] = waiting.shift();
    return numbers;
  });
  return { works: () => (failing = false), fails: () => (failing = true) };
}
const offered = (name) => screen.queryByRole('button', { name }) !== null;
/**
 * Whether the paragraph is there that tells to come back and copy "this one": only while there is a password.
 * A yes or a no, and not the paragraph: a failed assertion would print the whole element.
 */
const tellsToCopy = () => screen.queryByText(/copy this one/) !== null;

for (const [how, fail] of [
  ['no random numbers', () => { throw new Error('no random source'); }],
  ['random numbers that make no password', (numbers) => numbers],
]) {
  test(`with ${how}, the maker opens and says so, with no password to show or to copy`, async (t) => {
    const source = failsFirst(t, fail, ONE_COMMA);
    openMaker();
    const without = () => {
      assert.equal(screen.getByRole('button', { name: SECTION }).getAttribute('aria-expanded'), 'true');
      assert.equal(screen.getAllByRole('status').length, 1);
      assert.equal(screen.getByRole('status').textContent, NO_PASSWORD);
      assert.deepEqual(['Copy', 'Show password', 'Hide password'].filter(offered), []);
      assert.equal(document.querySelector('.password-box'), null);
      assert.equal(tellsToCopy(), false, 'told to copy a password that is not there');
    };
    without();
    assert.match(inspect(logged, { depth: 9 }), /Make a password.*Error: [Nn]o /s, 'the error was not logged');

    // Closed, it does not try. Opened again, and on "New one", it tries again.
    logged.length = 0;
    click(SECTION);
    assert.deepEqual(logged, []);
    click(SECTION);
    without();
    click('New one');
    without();

    source.works();
    click('New one');
    await says(/^New password made/);
    assert.equal(screen.getAllByRole('status').length, 1);
    assert.equal(tellsToCopy(), true, 'with a password, it is not told how to use it');
    assert.ok(!page().includes(ONE_COMMA), 'a password made after a failure is shown without being asked');
    click('Copy');
    await says(/^Copied/);
    assert.deepEqual(copied, [ONE_COMMA]);
  });
}

const NOT_REPLACED = 'This browser could not make a new one. The password shown is unchanged.';

test('"New one" that cannot make a password says so and keeps the old one, which still works', async (t) => {
  const source = failsFirst(t, () => { throw new Error('no random source'); }, ONE_COMMA, TWO_COMMAS);
  source.works();
  openMaker();
  click('Show password');
  assert.equal(shownPassword().textContent, ONE_COMMA);

  source.fails();
  click('New one');
  assert.equal(screen.getByRole('status').textContent, NOT_REPLACED);
  assert.equal(screen.getAllByRole('status').length, 1);
  assert.equal(shownPassword().textContent, ONE_COMMA);
  assert.equal(tellsToCopy(), true, 'the password is kept, and it is no longer told how to use it');
  click('Copy');
  await says(/^Copied/);
  assert.deepEqual(copied, [ONE_COMMA]);
  click('New one');
  assert.equal(screen.getByRole('status').textContent, NOT_REPLACED);

  // Hidden, the password is kept in the same words, and stays hidden.
  click('Hide password');
  assert.equal(screen.getByRole('status').textContent, '');
  click('New one');
  assert.equal(screen.getByRole('status').textContent, NOT_REPLACED);
  assert.ok(!page().includes(ONE_COMMA), 'a kept password is shown without being asked');
  click('Show password');
  assert.equal(shownPassword().textContent, ONE_COMMA);

  source.works();
  click('New one');
  await says(/^New password made/);
  assert.equal(shownPassword().textContent, TWO_COMMAS);
  assert.equal(screen.getAllByRole('status').length, 1);
  assert.ok(!inspect(logged, { depth: 9 }).includes(ONE_COMMA), 'the password was logged');
});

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
