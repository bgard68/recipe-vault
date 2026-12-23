// "Stop all sharing" in the account window, against a scripted API: nothing is sent before the user
// confirms, only a 204 counts as stopped, a failure never claims more than is known, and nothing
// reaches the next person's session.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { stopAllShares, wasRefused } from '../src/api/shareApi.ts';
import { SecurityModal } from '../src/components/SecurityModal.tsx';
import { ShareRecipeDialog } from '../src/components/ShareRecipeDialog.tsx';

const SESSION = {
  userId: 'one',
  email: 'one@example.test',
  displayName: 'One',
  provider: 'entra-external-id',
  storage: 'cosmos',
  tokenExpiresAt: null,
};
const noop = () => undefined;
const realFetch = globalThis.fetch;
const realError = console.error;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stopped = () => new Response(null, { status: 204 });

let sent;
let answer;
let closed;

beforeEach(() => {
  sent = [];
  answer = stopped;
  closed = 0;
  console.error = noop; // Failures are logged by design.
  globalThis.fetch = async (url, init) => {
    sent.push(`${init.method} ${url}`);
    return answer(init);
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
      onClose: () => (closed += 1),
      onRefreshToken: async () => null,
      onSessionUpdated: noop,
      onSignOut: noop,
      onDeleteAllData: noop,
    })
  );
const button = (name) => screen.getByRole('button', { name });
const press = (name) => {
  button(name).focus();
  fireEvent.click(button(name));
};
const focused = () => document.activeElement.textContent;
const said = () => screen.getByRole('status').textContent;

/** An answer the test gives later. */
function later() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { answer: () => promise, resolve };
}

test('it asks first, says what happens, and sends nothing until the user confirms', async () => {
  open();
  press('Stop All Sharing…');
  const question = screen.getByRole('group', { name: 'Stop sharing all your recipes?' });
  const facts = document.getElementById(question.getAttribute('aria-describedby')).textContent;
  for (const fact of [/Every link you have shared stops working/, /cannot be undone/, /make new links later/]) {
    assert.match(facts, fact);
  }
  assert.equal(focused(), 'Cancel');
  press('Cancel');
  assert.equal(focused(), 'Stop All Sharing…');
  assert.deepEqual(sent, []);

  press('Stop All Sharing…');
  press('Stop All Links');
  await waitFor(() => assert.match(said(), /All sharing is stopped/));
  assert.deepEqual(sent, ['DELETE /api/shares']);
  assert.equal(focused(), 'Stop All Sharing…');
});

test('Escape answers the question and leaves the account window open', () => {
  open();
  press('Stop All Sharing…');
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.equal(screen.queryByRole('group') === null, true);
  assert.equal(closed, 0);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.equal(closed, 1);
});

test('while it runs it is sent once, says nothing is stopped yet, and the window stays open', async () => {
  const stop = later();
  answer = stop.answer;
  open();
  press('Stop All Sharing…');
  const confirm = button('Stop All Links');
  act(() => {
    confirm.click();
    confirm.click();
  });
  await waitFor(() => assert.equal(sent.length, 1));
  assert.equal(said(), 'Stopping all sharing…');
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(screen.getByRole('dialog'));
  fireEvent.click(button('Close security settings'));
  assert.equal(closed, 0);
  assert.ok(screen.getByRole('group').contains(document.activeElement));
  await act(async () => stop.resolve(stopped()));
  assert.match(said(), /All sharing is stopped/);
  assert.equal(sent.length, 1);
  fireEvent.click(button('Close security settings'));
  assert.equal(closed, 1);
});

for (const [name, response, reason] of [
  ['a 500', () => json(500, { error: 'x' }), /Some of your links may still work/],
  ['a 200 that is not the promised answer', () => json(200, {}), /Some of your links may still work/],
  ['an API that does not have it yet', () => json(404, { error: 'x' }), /Please try again/],
  ['a refusal', () => json(403, { error: 'Not allowed.' }), /Not allowed\. Some of your links may still work/],
]) {
  test(`after ${name} it does not say stopped, and trying again works`, async () => {
    answer = response;
    open();
    press('Stop All Sharing…');
    press('Stop All Links');
    const alert = await screen.findByRole('alert');
    assert.match(alert.textContent, /^We could not stop all sharing\./);
    assert.match(alert.textContent, reason);
    assert.doesNotMatch(alert.textContent, /recipe was not found/);
    assert.equal(said(), '');
    assert.equal(focused(), 'Try Again');
    answer = stopped;
    press('Try Again');
    await waitFor(() => assert.match(said(), /All sharing is stopped/));
    assert.equal(screen.queryByRole('alert') === null, true);
  });
}

test('a late answer is dropped once the session has ended', async () => {
  for (const response of [stopped, () => json(500, {})]) {
    setCurrentSession(SESSION);
    const stop = later();
    answer = stop.answer;
    open();
    press('Stop All Sharing…');
    press('Stop All Links');
    await waitFor(() => assert.equal(sent.length, 1));
    setCurrentSession({ ...SESSION, userId: 'two' });
    await act(async () => stop.resolve(response()));
    assert.equal(screen.queryByRole('alert') === null, true);
    assert.doesNotMatch(document.body.textContent, /All sharing is stopped/);
    assert.equal(sent.length, 1);
    sent = [];
    cleanup();
  }
});

test('recipes kept only in this browser have no links to stop', () => {
  open({ ...SESSION, provider: 'local-preview', storage: 'browser-local' });
  assert.equal(screen.queryByRole('button', { name: /Stop All Sharing/ }) === null, true);
});

/** A failure that is sent again at once. It may come after some of the work was done. */
const passing = (status) => new Response('{}', { status, headers: { 'Retry-After': '0' } });

/** The share dialog of a shared recipe, whose link ends on the first try, before that try fails. */
async function openShared(...answers) {
  let shared = true;
  answer = ({ method }) => {
    if (method === 'GET') return json(200, { shared });
    shared = false;
    return answers.shift();
  };
  render(h(ShareRecipeDialog, { recipe: { id: 'r1', title: 'Soup' }, onClose: noop }));
  await screen.findByRole('button', { name: 'Stop sharing' });
}
const changes = () => sent.filter((request) => !request.startsWith('GET')).length;

for (const status of [401, 403]) {
  for (const first of [429, 503]) {
    test(`a ${status} after a ${first} does not say that the links have not changed`, async () => {
      const answers = [passing(first), json(status, { error: 'x' })];
      answer = () => answers.shift();
      open();
      press('Stop All Sharing…');
      press('Stop All Links');
      const alert = await screen.findByRole('alert');
      assert.equal(sent.length, 2);
      assert.match(alert.textContent, /Some of your links may still work\.$/);
    });

    test(`stopping one link: a ${status} after a ${first} makes the dialog ask what is true now`, async () => {
      await openShared(passing(first), json(status, { error: 'x' }));
      press('Stop sharing');
      await screen.findByText('Sharing is off.');
      assert.equal(changes(), 2);
    });
  }

  // A 503 is not in this list: making a link is not sent again after one.
  test(`replacing a link: a ${status} after a 429 does not show the ended link as on`, async () => {
    await openShared(passing(429), json(status, { error: 'x' }));
    press('Make a new link');
    press('Replace the link');
    const alert = await screen.findByRole('alert');
    assert.equal(changes(), 2);
    assert.match(alert.textContent, /The earlier link may have stopped working\.$/);
    assert.ok(screen.getByText('Sharing is off.'));
  });
}

test('a second 401 after the sign-in was renewed still changed nothing, unless a try before it was throttled', async () => {
  const failure = async (...answers) => {
    const renewals = [];
    answer = () => answers.shift();
    const getToken = async (renew) => {
      renewals.push(renew);
      return 'test-token';
    };
    const err = await stopAllShares({ isSessionCurrent: () => true }, { getToken }).catch((e) => e);
    assert.deepEqual(renewals, [false, true]);
    assert.equal(answers.length, 0);
    assert.equal(err.status, 401);
    return err;
  };
  assert.equal(wasRefused(await failure(json(401, {}), json(401, {}))), true);
  assert.equal(wasRefused(await failure(passing(429), json(401, {}), json(401, {}))), false);
});
