// The share dialog against a scripted API: what it says before it does anything, the link and its
// clipboard fallback, errors that never claim more than the server said, and one user's link or
// late answer never reaching the next user's session.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';

// Components import their own stylesheet, which Node cannot load.
registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context),
});
const { setCurrentSession } = await import('../src/api/authSessionStore.ts');
const { ShareRecipeDialog } = await import('../src/components/ShareRecipeDialog.tsx');

const TOKEN = 'A'.repeat(42) + '_';
const LINK = `http://localhost/#share=${TOKEN}`;
const RECIPE = { id: 'r/1', title: 'Soup <b>' };
const realFetch = globalThis.fetch;
const realError = console.error;
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const shared = (value) => () => json(200, { shared: value });

/** Every request sent, and the answers to give, by method. A list is used up in order. */
let sent;
let answers;
let closed;

beforeEach(() => {
  sent = [];
  answers = {};
  closed = 0;
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = async (url, init) => {
    sent.push({ method: init.method, url, body: init.body });
    const next = answers[init.method];
    const answer = Array.isArray(next) ? next.shift() : next;
    if (!answer) throw new Error(`The test did not script ${init.method}`);
    return answer();
  };
  setCurrentSession({ userId: 'one' });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  console.error = realError;
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
  else delete navigator.clipboard;
});

const dialog = () => h(ShareRecipeDialog, { recipe: RECIPE, onClose: () => (closed += 1) });
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const text = () => document.body.textContent;
const methods = () => sent.map((r) => r.method);

async function open(isShared) {
  answers.GET ??= shared(isShared);
  const view = render(dialog());
  await screen.findByRole('button', { name: isShared ? 'Stop sharing' : 'Create a link' });
  return view;
}

async function createLink() {
  answers.POST ??= () => json(200, { token: TOKEN });
  click('Create a link');
  return await screen.findByLabelText('Link to this recipe');
}

/** An answer the test gives later. */
function later() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { answer: () => promise, resolve };
}

function setClipboard(writeText) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: writeText && { writeText } });
}

test('it says what sharing does before anything is shared', async () => {
  await open(false);
  assert.deepEqual(methods(), ['GET']);
  assert.equal(sent[0].url, '/api/recipes/r%2F1/share');
  for (const fact of [/without signing in/, /photo and its source are visible/, /notes, your rating and your name are not shown/, /edit the recipe later/, /turn sharing off at any time/]) {
    assert.match(document.getElementById('share-facts').textContent, fact);
  }
  assert.match(text(), /Sharing is off\./);
});

for (const [name, answer] of [
  ['fails', () => json(500, {})],
  ['does not say', () => json(200, {})],
  ['says it as text', () => json(200, { shared: 'false' })],
]) {
  test(`when the first check ${name}, the dialog says that it does not know, never off`, async () => {
    answers.GET = answer;
    render(dialog());
    await screen.findByText('We do not know whether sharing is on.');
    assert.match(screen.getByRole('alert').textContent, /could not check whether this recipe is shared/);
    assert.doesNotMatch(text(), /Sharing is off|Sharing is on|already has a link/);
    assert.ok(!screen.queryByRole('button', { name: 'Create a link' }));
  });
}

test('until the first check is answered, the dialog says neither on nor off', async () => {
  const check = later();
  answers.GET = check.answer;
  render(dialog());
  await waitFor(() => assert.deepEqual(methods(), ['GET']));
  assert.match(text(), /Checking whether this recipe is shared/);
  assert.doesNotMatch(text(), /Sharing is off|Sharing is on|already has a link/);
  await act(async () => check.resolve(json(200, { shared: false })));
  await screen.findByText('Sharing is off.');
});

test('the dialog has a name, a description, focus and a labelled close button', async () => {
  await open(false);
  const box = screen.getByRole('dialog', { name: 'Share recipe' });
  assert.ok(document.getElementById(box.getAttribute('aria-describedby')));
  assert.ok(box.contains(document.activeElement));
  click('Close sharing');
  assert.equal(closed, 1);
});

test('creating a link shows it once; opening the dialog again only says that sharing is on', async () => {
  const view = await open(false);
  button('Create a link').focus();
  const field = await createLink();
  assert.equal(field.value, LINK);
  assert.match(text(), /Sharing is on.*shown only this once/);
  view.unmount();

  answers.GET = shared(true);
  await open(true);
  assert.ok(!screen.queryByLabelText('Link to this recipe'));
  assert.match(text(), /already has a link.*cannot be shown again/);
});

test('focus is on Copy link after a link was made and after it was replaced', async () => {
  await open(false);
  button('Create a link').focus();
  await createLink();
  assert.equal(document.activeElement.textContent, 'Copy link');

  const next = 'B'.repeat(43);
  answers.POST = () => json(200, { token: next });
  button('Make a new link').focus();
  click('Make a new link');
  button('Replace the link').focus();
  click('Replace the link');
  await waitFor(() => assert.ok(screen.getByLabelText('Link to this recipe').value.endsWith(next)));
  assert.equal(document.activeElement.textContent, 'Copy link');
});

test('focus stays in the dialog when the button just pressed goes away', async () => {
  answers.DELETE = () => new Response(null, { status: 204 });
  await open(true);
  button('Stop sharing').focus();
  click('Stop sharing');
  await screen.findByText('Sharing is off.');
  assert.ok(screen.getByRole('dialog').contains(document.activeElement));
});

test('a click beside the dialog closes it, but not while it shows a link', async () => {
  await open(false);
  fireEvent.click(screen.getByRole('dialog'));
  assert.equal(closed, 1);
  await createLink();
  fireEvent.click(screen.getByRole('dialog'));
  assert.equal(closed, 1);
});

test('Copy link copies it and says so', async () => {
  const copied = [];
  setClipboard(async (value) => copied.push(value));
  await open(false);
  await createLink();
  click('Copy link');
  await screen.findByText('Link copied.');
  assert.deepEqual(copied, [LINK]);
});

for (const [name, writeText] of [
  ['refused', async () => { throw new DOMException('no', 'NotAllowedError'); }],
  ['missing', undefined],
]) {
  test(`with the clipboard ${name}, the link is selected and the user is told how to copy it`, async () => {
    setClipboard(writeText);
    await open(false);
    const field = await createLink();
    click('Copy link');
    await screen.findByText(/did not let us copy/);
    assert.ok(document.activeElement === field, 'the link has focus');
    assert.equal(field.selectionEnd - field.selectionStart, LINK.length);
    assert.doesNotMatch(text(), /Link copied/);
  });
}

test('a new link is made only after the user confirms that the old one stops working', async () => {
  answers.POST = () => json(200, { token: TOKEN });
  await open(true);
  click('Make a new link');
  assert.match(text(), /The old link stops working/);
  assert.deepEqual(methods(), ['GET']);
  click('Keep the old link');
  assert.deepEqual(methods(), ['GET']);
  click('Make a new link');
  click('Replace the link');
  assert.equal((await screen.findByLabelText('Link to this recipe')).value, LINK);
  assert.deepEqual(methods(), ['GET', 'POST']);
});

test('a double click creates one link', async () => {
  answers.POST = () => json(200, { token: TOKEN });
  await open(false);
  const create = button('Create a link');
  act(() => {
    create.click();
    create.click();
  });
  await screen.findByLabelText('Link to this recipe');
  assert.deepEqual(methods(), ['GET', 'POST']);
});

test('sharing is called off once the server answered 204', async () => {
  const stop = later();
  answers.DELETE = stop.answer;
  await open(true);
  click('Stop sharing');
  assert.doesNotMatch(text(), /Sharing is off/);
  await act(async () => stop.resolve(new Response(null, { status: 204 })));
  await screen.findByText('Sharing is off.');
});

for (const [name, answer] of [
  ['a 500', () => json(500, { error: 'x' })],
  ['a 200 that is not the promised answer', () => json(200, {})],
]) {
  test(`after ${name} to Stop sharing, it does not say off while the server says on`, async () => {
    answers.DELETE = answer;
    await open(true);
    click('Stop sharing');
    assert.match((await screen.findByRole('alert')).textContent, /could not turn sharing off/);
    assert.doesNotMatch(text(), /Sharing is off/);
    assert.ok(button('Stop sharing'));
  });
}

test('when neither the stop nor the check after it is answered, it says that it does not know', async () => {
  answers.GET = [shared(true), () => json(500, {}), shared(false)];
  answers.DELETE = () => json(500, {});
  await open(true);
  click('Stop sharing');
  await screen.findByText('We do not know whether sharing is on.');
  assert.doesNotMatch(text(), /Sharing is off|Sharing is on|already has a link/);
  click('Check again');
  await screen.findByText('Sharing is off.');
});

test('a lost answer to Create a link leaves what the server says: on, with no link to show', async () => {
  answers.GET = [shared(false), shared(true)];
  answers.POST = () => {
    throw new TypeError('Failed to fetch');
  };
  await open(false);
  click('Create a link');
  assert.match((await screen.findByRole('alert')).textContent, /could not make a link.*could not be reached/);
  assert.match(text(), /This recipe already has a link/);
  assert.equal(methods().filter((m) => m === 'POST').length, 1, 'an unanswered POST was sent again');
});

test('a new link that may have replaced the earlier one says that the earlier one may have stopped', async () => {
  answers.POST = () => json(500, {});
  await open(true);
  click('Make a new link');
  click('Replace the link');
  assert.match((await screen.findByRole('alert')).textContent, /The earlier link may have stopped working\.$/);
});

test('making a link may take 90 seconds, because it is never sent twice', async () => {
  const realTimeout = AbortSignal.timeout;
  const limits = [];
  AbortSignal.timeout = (ms) => {
    limits.push(ms);
    return realTimeout.call(AbortSignal, ms);
  };
  try {
    await open(false);
    limits.length = 0;
    await createLink();
    assert.deepEqual(limits, [90_000]);
  } finally {
    AbortSignal.timeout = realTimeout;
  }
});

test('when another request changed sharing at the same time, it says so and claims neither on nor off', async () => {
  const conflict = 'Sharing for this recipe was changed at the same time by another request. Please try again.';
  answers.GET = [shared(false), shared(true)];
  answers.POST = () => json(409, { error: conflict });
  await open(false);
  click('Create a link');
  assert.equal((await screen.findByRole('alert')).textContent, `We could not make a link. ${conflict}`);
  assert.match(text(), /We do not know whether sharing is on\./);
  assert.doesNotMatch(text(), /Sharing is off|Sharing is on|already has a link/);
  assert.deepEqual(methods(), ['GET', 'POST']);
  click('Check again');
  await screen.findByText(/This recipe already has a link/);
});

test('a hostile token in the answer is never shown as a link', async () => {
  answers.POST = () => json(200, { token: 'x"><script>alert(1)</script>' });
  await open(false);
  click('Create a link');
  await screen.findByRole('alert');
  assert.ok(!screen.queryByLabelText('Link to this recipe'));
  assert.doesNotMatch(text(), /script/);
});

test('a 403 shows the reason and keeps the state, without asking again', async () => {
  answers.POST = () => json(403, { error: 'Sharing is turned off for now.' });
  await open(false);
  click('Create a link');
  assert.match((await screen.findByRole('alert')).textContent, /could not make a link\. Sharing is not available on this site right now\. There is nothing you need to change\./);
  assert.match(text(), /Sharing is off\./);
  assert.deepEqual(methods(), ['GET', 'POST']);
});

test('a link made for one user never shows in the next session, and the dialog closes', async () => {
  const create = later();
  answers.POST = create.answer;
  const view = await open(false);
  click('Create a link');
  await waitFor(() => assert.deepEqual(methods(), ['GET', 'POST']));
  setCurrentSession({ userId: 'two' });
  // No render yet: the answer itself must be dropped.
  await act(async () => create.resolve(json(200, { token: TOKEN })));
  assert.doesNotMatch(document.body.innerHTML, new RegExp(TOKEN));
  view.rerender(dialog());
  assert.ok(!screen.queryByRole('dialog'));
  assert.ok(closed >= 1);
});

test('a link already on screen goes with its session', async () => {
  const view = await open(false);
  await createLink();
  setCurrentSession(null);
  view.rerender(dialog());
  assert.ok(!screen.queryByLabelText('Link to this recipe'));
});

test('a failure after the session ended is not shown, and no request follows it', async () => {
  const stop = later();
  answers.DELETE = stop.answer;
  await open(true);
  click('Stop sharing');
  await waitFor(() => assert.deepEqual(methods(), ['GET', 'DELETE']));
  setCurrentSession({ userId: 'two' });
  await act(async () => stop.resolve(json(500, {})));
  assert.ok(!screen.queryByRole('alert'));
  assert.deepEqual(methods(), ['GET', 'DELETE']);
});

test('after a refused copy the link keeps the focus, even when Copy is pressed the moment it appears', async () => {
  // Without a clipboard the refusal comes at once, before any effect that React runs later.
  setClipboard(undefined);
  await open(false);
  answers.POST = () => json(200, { token: TOKEN });
  const before = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false; // As in a browser: effects run when React chooses.
  const appeared = new MutationObserver(() => {
    const copy = screen.queryByRole('button', { name: 'Copy link' });
    if (!copy) return;
    appeared.disconnect();
    copy.click();
  });
  try {
    appeared.observe(document.body, { childList: true, subtree: true });
    button('Create a link').click();
    await waitFor(() => assert.match(text(), /did not let us copy/));
    await new Promise((resolve) => setTimeout(resolve, 50)); // Later effects have run by then.
    assert.ok(document.activeElement === screen.getByLabelText('Link to this recipe'), 'the link has focus');
  } finally {
    appeared.disconnect();
    globalThis.IS_REACT_ACT_ENVIRONMENT = before;
  }
});

test('Escape closes this dialog and not the recipe window under it', async () => {
  let below = 0;
  const onKeyDown = (e) => {
    if (e.key === 'Escape') below += 1;
  };
  window.addEventListener('keydown', onKeyDown);
  try {
    await open(false);
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    assert.deepEqual([closed, below], [1, 0]);

    // While a request runs, it closes neither.
    const create = later();
    answers.POST = create.answer;
    click('Create a link');
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    assert.deepEqual([closed, below], [1, 0]);
    await act(async () => create.resolve(json(200, { token: TOKEN })));
  } finally {
    window.removeEventListener('keydown', onKeyDown);
  }
});
