// The bar with one thing to do: how long it stays, what holds it, what it does in the place of a toast, and
// where the focus goes. It knows nothing of recipes; undoInApp.test.mjs has Undo in the real app.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, StrictMode, useRef, useState } from 'react';
import { ActionBar } from '../src/components/ActionBar.tsx';
import { useActionBar } from '../src/hooks/useActionBar.ts';
import { readRules, styleOf } from './support/stylesheet.mjs';

const LASTS = 10_000;
let clock;
let bar;
let setToast;
let notified;
let pageHidden;

/** The page around the bar, as App.tsx has it. */
function Page() {
  const mainRef = useRef(null);
  const [toast, set] = useState(null);
  setToast = (text) => act(() => set(text));
  bar = useActionBar({ toast, notify: (text) => notified.push(text), returnFocusTo: mainRef });
  return h(
    'main',
    { ref: mainRef, tabIndex: -1 },
    h(ActionBar, { bar }),
    h('button', { type: 'button' }, 'Elsewhere'),
    h('div', { className: `toast${bar.hidesToast ? ' behind-bar' : ''}` }, toast)
  );
}

beforeEach(() => {
  clock = 0;
  notified = [];
  pageHidden = false;
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(performance, 'now', () => clock);
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => pageHidden });
  render(h(StrictMode, null, h(Page)));
});
afterEach(() => {
  cleanup();
  mock.timers.reset();
  mock.restoreAll();
  delete document.hidden;
});

const offer = (extra = {}) => ({
  text: { before: '“', name: 'Chili', after: '” deleted' },
  action: 'Undo',
  running: 'Putting it back…',
  hint: 'You can undo this.',
  lasts: LASTS,
  replaces: 'Recipe deleted',
  run: async () => null,
  ...extra,
});
/** An action to end from outside. */
function held() {
  let end;
  const answer = new Promise((resolve) => (end = resolve));
  let runs = 0;
  return { run: () => (runs++, answer), end: (next) => act(async () => end(next)), runs: () => runs };
}
const show = (extra) => act(() => bar.show(offer(extra)));
const pass = (ms) =>
  act(() => {
    clock += ms;
    mock.timers.tick(ms);
  });
const box = () => document.querySelector('.action-bar');
const text = () => document.querySelector('.action-bar-text')?.textContent;
const button = (name) => screen.queryByRole('button', { name });
const status = () => screen.getByRole('status').textContent;
const main = () => document.querySelector('main');
const press = (name) => act(async () => fireEvent.click(button(name)));

test('it stays for its time and then goes, and its status line is always in the page', () => {
  assert.equal(status(), '');
  show();
  assert.equal(text(), '“Chili” deleted');
  assert.equal(status(), 'You can undo this.');
  assert.equal(button('Close'), null, 'it goes by itself');
  pass(LASTS - 1);
  assert.ok(box());
  pass(1);
  assert.equal(box(), null);
  assert.equal(status(), '');
});

for (const [name, hold, letGo] of [
  ['the pointer is over it', () => fireEvent.pointerEnter(box()), () => fireEvent.pointerLeave(box())],
  ['the focus is in it', () => act(() => button('Undo').focus()), () => act(() => button('Elsewhere').focus())],
  ['a message is in its place', () => setToast('Something else'), () => setToast(null)],
  [
    'the page is hidden',
    () => act(() => ((pageHidden = true), document.dispatchEvent(new Event('visibilitychange')))),
    () => act(() => ((pageHidden = false), document.dispatchEvent(new Event('visibilitychange')))),
  ],
]) {
  test(`its time stands still while ${name}, and goes on with what was left`, () => {
    show();
    pass(6000);
    hold();
    pass(60_000);
    assert.ok(box(), 'held');
    letGo();
    pass(3999);
    assert.ok(box(), 'with the time it had left');
    pass(1);
    assert.equal(box(), null);
  });
}

test('the toast that says the same is only read out; any other one is in the place of the bar', () => {
  setToast('Recipe deleted');
  show();
  const toast = document.querySelector('.toast');
  assert.match(toast.className, /behind-bar/);
  assert.equal(toast.textContent, 'Recipe deleted');
  assert.doesNotMatch(box().className, /covered/);
  setToast('Something else');
  assert.doesNotMatch(toast.className, /behind-bar/);
  assert.match(box().className, /covered/);
  setToast(null);
  assert.doesNotMatch(box().className, /covered/);
});

for (const [name, lasts, end] of [
  ['closed', null, () => fireEvent.click(button('Close'))],
  ['out of time', LASTS, () => pass(LASTS)],
  ['cleared', LASTS, () => act(() => bar.clear())],
]) {
  test(`once it is ${name}, the toast that said the same does not show again; the next one does`, () => {
    const toastClass = () => document.querySelector('.toast').className;
    setToast('Recipe deleted');
    show({ lasts });
    end();
    assert.equal(box(), null);
    assert.match(toastClass(), /behind-bar/);
    setToast(null);
    setToast('Recipe deleted');
    assert.doesNotMatch(toastClass(), /behind-bar/, 'a new one, with no bar');
  });
}

test('when something newer makes it out of date, its toast is seen, and a failure of its action is still told', async () => {
  const action = held();
  setToast('Recipe deleted');
  show({ run: action.run });
  await press('Undo');
  act(() => bar.withdraw());
  assert.equal(box(), null);
  assert.doesNotMatch(document.querySelector('.toast').className, /behind-bar/);
  await action.end(offer({ text: 'Not done.' }));
  assert.equal(box(), null);
  assert.deepEqual(notified, ['Not done.']);
});

test('without a time limit it stays until it is closed, and the focus goes back to the page', () => {
  show({ lasts: null });
  pass(3_600_000);
  button('Close').focus();
  fireEvent.click(button('Close'));
  assert.equal(box(), null);
  assert.ok(document.activeElement === main());
});

test('it takes no focus, and is the first stop after the main area', () => {
  act(() => main().focus());
  show();
  assert.ok(document.activeElement === main());
  assert.ok(main().querySelector('button') === button('Undo'));
});

test('while its action runs it says so, keeps the focus, cannot be closed, and a second press does nothing', async () => {
  const action = held();
  show({ run: action.run, lasts: null });
  const undo = button('Undo');
  undo.focus();
  act(() => {
    undo.click();
    undo.click();
  });
  assert.equal(action.runs(), 1, 'a double click is one action');
  assert.equal(text(), 'Putting it back…');
  assert.equal(status(), 'Putting it back…');
  assert.equal(undo.getAttribute('aria-disabled'), 'true');
  assert.ok(document.activeElement === undo);
  fireEvent.click(button('Close'));
  assert.ok(box());
  await action.end(null);
  assert.equal(box(), null);
  assert.ok(document.activeElement === main());
});

test('its time stands still while the action runs', async () => {
  const action = held();
  show({ run: action.run });
  await press('Undo');
  pass(LASTS * 2);
  assert.ok(box());
  await action.end(null);
  assert.equal(box(), null);
});

test('when it ends and the focus is elsewhere, the focus stays there', async () => {
  show();
  button('Elsewhere').focus();
  await press('Undo');
  assert.equal(box(), null);
  assert.ok(document.activeElement === button('Elsewhere'));
});

test('a failure is an alert that stays, with the focus still on the button', async () => {
  const again = offer({ text: 'Not done. Offline.', action: 'Try again', hint: undefined, lasts: null, failed: true });
  show({ run: async () => again });
  const undo = button('Undo');
  undo.focus();
  await press('Undo');
  assert.equal(screen.getByRole('alert').textContent, 'Not done. Offline.');
  assert.ok(document.activeElement === undo);
  assert.equal(undo.textContent, 'Try again');
  assert.equal(undo.getAttribute('aria-disabled'), 'false');
  pass(3_600_000);
  assert.ok(box());
  await press('Try again');
  assert.equal(box(), null);
});

test('a newer offer replaces the one on screen and has its whole time', () => {
  show();
  pass(9000);
  show({ text: 'Another one' });
  assert.equal(text(), 'Another one');
  pass(LASTS - 1);
  assert.ok(box());
  pass(1);
  assert.equal(box(), null);
});

test('what an older action comes to leaves a newer offer alone, and a failure of it is still told', async () => {
  for (const [next, told] of [
    [null, []],
    [offer({ text: 'Not done.' }), ['Not done.']],
  ]) {
    const action = held();
    show({ run: action.run });
    await press('Undo');
    show({ text: 'Another one' });
    assert.equal(button('Undo').getAttribute('aria-disabled'), 'false');
    await action.end(next);
    assert.equal(text(), 'Another one');
    assert.deepEqual(notified, told);
  }
});

test('after it is cleared, a late answer shows and says nothing', async () => {
  const action = held();
  show({ run: action.run });
  await press('Undo');
  act(() => bar.clear());
  await action.end(offer({ text: 'Not done.' }));
  assert.equal(box(), null);
  assert.deepEqual(notified, []);
});

test('a failure, which can be high, is not seen over an open window, and the bar is never printed', () => {
  show();
  assert.match(box().className, /\bno-print\b/);
  const style = styleOf(readRules('actionBar.css'), "body:has([aria-modal='true']) .action-bar.failed");
  assert.deepEqual(style, { visibility: 'hidden' });
  const printed = readRules('styles.css').filter(({ within, selectors }) => within === '@media print' && selectors.includes('.no-print'));
  assert.ok(printed.some(({ style: rule }) => rule.display?.startsWith('none')));
});

test('a held Enter key does not press it again', () => {
  show();
  assert.equal(fireEvent.keyDown(button('Undo'), { key: 'Enter', repeat: true }), false);
  assert.equal(fireEvent.keyDown(button('Undo'), { key: 'Enter' }), true);
});
