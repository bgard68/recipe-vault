// Browsers that the build supports but that lack AbortSignal.any (Chrome 111-115, Firefox 114-123,
// Safari 16.4-17.3): requests work there, and leave no listener behind on a long-lived signal.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { fetchWithRetry } from '../src/api/fetchWithRetry.ts';
import { anySignal } from '../src/utils/anySignal.ts';
import { RequestTimeoutError } from '../src/utils/errors.ts';

const realAny = AbortSignal.any;
beforeEach(() => {
  AbortSignal.any = undefined;
});
afterEach(() => {
  AbortSignal.any = realAny;
});

/** A controller, and how many abort listeners its signal has now. */
function watched() {
  const controller = new AbortController();
  const { signal } = controller;
  const listeners = new Set();
  const [add, remove] = [signal.addEventListener.bind(signal), signal.removeEventListener.bind(signal)];
  signal.addEventListener = (type, listener, options) => (listeners.add(listener), add(type, listener, options));
  signal.removeEventListener = (type, listener) => (listeners.delete(listener), remove(type, listener));
  return { controller, signal, count: () => listeners.size };
}

/** A fetch that settles only when its signal aborts, with the signal's reason. */
const hang = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });

test('a request with a caller signal and a time limit is sent and answered', async () => {
  const caller = new AbortController();
  const fetch = async () => new Response('ok');
  const response = await fetchWithRetry('/x', {}, { signal: caller.signal, attemptTimeoutMs: 1000 }, { fetch });
  assert.equal(await response.text(), 'ok');
});

test('the caller can still stop it, with their own reason', async () => {
  const caller = new AbortController();
  const reason = new Error('left the page');
  const pending = fetchWithRetry('/x', {}, { signal: caller.signal, attemptTimeoutMs: 1000 }, { fetch: hang });
  caller.abort(reason);
  await assert.rejects(pending, (err) => err === reason);
});

test('the time limit still ends a hung attempt', async () => {
  const { signal } = new AbortController();
  await assert.rejects(
    fetchWithRetry('/x', { method: 'POST' }, { signal, attemptTimeoutMs: 5 }, { fetch: hang }),
    RequestTimeoutError
  );
});

test('the first abort wins, and every listener is taken off', () => {
  const [a, b] = [watched(), watched()];
  const signal = anySignal([a.signal, b.signal]);
  let aborts = 0;
  signal.addEventListener('abort', () => (aborts += 1));
  assert.deepEqual([signal.aborted, a.count(), b.count()], [false, 1, 1]);

  const reason = new Error('second');
  b.controller.abort(reason);
  a.controller.abort(new Error('too late'));
  assert.deepEqual([signal.reason === reason, aborts, a.count(), b.count()], [true, 1, 0, 0]);
});

test('a signal that has already aborted counts at once and adds no listener', () => {
  const [open, done] = [watched(), watched()];
  const reason = new Error('before');
  done.controller.abort(reason);
  const signal = anySignal([open.signal, done.signal]);
  assert.deepEqual([signal.aborted, signal.reason === reason, open.count(), done.count()], [true, true, 0, 0]);
});

test('after many answered requests nothing stays on the caller signal once their limits have passed', async () => {
  const caller = watched();
  const fetch = async () => new Response('ok');
  for (let i = 0; i < 20; i++) {
    await fetchWithRetry('/x', {}, { signal: caller.signal, attemptTimeoutMs: 10 }, { fetch });
  }
  for (let waited = 0; caller.count() > 0 && waited < 2000; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(caller.count(), 0);
  assert.equal(caller.signal.aborted, false);
});

test("the browser's own AbortSignal.any is used where there is one", () => {
  const made = new AbortController().signal;
  AbortSignal.any = () => made;
  assert.equal(anySignal([new AbortController().signal]) === made, true);
});
