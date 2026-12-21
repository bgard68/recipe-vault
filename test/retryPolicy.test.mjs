import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_ATTEMPTS,
  MAX_RETRY_AFTER_MS,
  mayHaveReachedEndpoint,
  parseRetryAfterMs,
  retryDelayMs,
  SERVER_DEDUPLICATES_IDEMPOTENCY_KEYS,
  shouldRetry,
} from '../src/api/retryPolicy.ts';
import { abortableSleep, fetchWithRetry } from '../src/api/fetchWithRetry.ts';

// ---- mayHaveReachedEndpoint ---------------------------------------------------------------

test('only a 429 is known not to have reached the endpoint; no answer or a 5xx may have', () => {
  assert.equal(mayHaveReachedEndpoint({ status: 429, networkError: false }), false);
  assert.equal(mayHaveReachedEndpoint({ networkError: true }), true);
  for (const status of [502, 503, 504, 409]) {
    assert.equal(mayHaveReachedEndpoint({ status, networkError: false }), true, `status ${status}`);
  }
});

test('fetchWithRetry reports each resent attempt to onResend, and not the final one', async () => {
  const outcomes = [];
  const steps = [() => new Response('', { status: 429 }), new TypeError('reset'), () => new Response('', { status: 404 })];
  let n = 0;
  const fetch = async () => {
    const step = steps[n++];
    if (step instanceof Error) throw step;
    return step();
  };
  const response = await fetchWithRetry(
    '/x',
    { method: 'DELETE' },
    { onResend: (o) => outcomes.push(o) },
    { fetch, sleep: async () => undefined, random: () => 0 }
  );
  assert.equal(response.status, 404);
  assert.deepEqual(outcomes, [{ status: 429, networkError: false }, { networkError: true }]);
});

// ---- shouldRetry: status x method matrix --------------------------------------------------

const RETRY_STATUSES = [429, 502, 503, 504];
const NEVER_STATUSES = [400, 401, 403, 404, 409, 412, 422, 500, 501];

test('idempotent methods retry 429/502/503/504 and network errors', () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'get', undefined]) {
    for (const status of RETRY_STATUSES) {
      assert.equal(shouldRetry({ method, status, networkError: false, hasIdempotencyKey: false, attempt: 1 }), true, `${method} ${status}`);
    }
    assert.equal(shouldRetry({ method, networkError: true, hasIdempotencyKey: false, attempt: 1 }), true, `${method} network`);
  }
});

test('a keyed POST retries 429/502/503/504 and network errors now the server deduplicates', () => {
  assert.equal(SERVER_DEDUPLICATES_IDEMPOTENCY_KEYS, true);
  const base = { method: 'POST', networkError: false, hasIdempotencyKey: true, attempt: 1 };
  for (const status of [429, 502, 503, 504]) {
    assert.equal(shouldRetry({ ...base, status }), true, `${status}`);
  }
  assert.equal(shouldRetry({ ...base, networkError: true }), true, 'network');
  for (const status of [400, 422, 500]) {
    assert.equal(shouldRetry({ ...base, status }), false, `${status}`);
  }
});

test('an unkeyed POST retries only 429', () => {
  const base = { method: 'POST', networkError: false, hasIdempotencyKey: false, attempt: 1 };
  assert.equal(shouldRetry({ ...base, status: 429 }), true);
  for (const status of [502, 503, 504]) {
    assert.equal(shouldRetry({ ...base, status }), false, `${status}`);
  }
  assert.equal(shouldRetry({ ...base, networkError: true }), false, 'network');
});

test('other 4xx and 500 are never retried, keyed or not (except 409 on a keyed POST)', () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'POST']) {
    for (const hasIdempotencyKey of [false, true]) {
      for (const status of NEVER_STATUSES) {
        // The one exception, pinned by its own test just below.
        if (method === 'POST' && hasIdempotencyKey && status === 409) continue;
        assert.equal(shouldRetry({ method, status, networkError: false, hasIdempotencyKey, attempt: 1 }), false, `${method} ${status}`);
      }
    }
  }
});

test('409 is retried only on a keyed POST (the same key is still being processed)', () => {
  const base = { status: 409, networkError: false, attempt: 1 };
  assert.equal(shouldRetry({ ...base, method: 'POST', hasIdempotencyKey: true }), true, 'keyed POST');
  assert.equal(shouldRetry({ ...base, method: 'post', hasIdempotencyKey: true }), true, 'keyed post');
  assert.equal(shouldRetry({ ...base, method: 'POST', hasIdempotencyKey: true, attempt: MAX_ATTEMPTS }), false, 'cap');
  assert.equal(shouldRetry({ ...base, method: 'POST', hasIdempotencyKey: false }), false, 'unkeyed POST');
  // PUT answers 409 for a concurrent edit: a real conflict, keyed or not.
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH', undefined]) {
    for (const hasIdempotencyKey of [false, true]) {
      assert.equal(shouldRetry({ ...base, method, hasIdempotencyKey }), false, `${method} keyed=${hasIdempotencyKey}`);
    }
  }
});

test('PATCH is not treated as idempotent', () => {
  assert.equal(shouldRetry({ method: 'PATCH', status: 503, networkError: false, hasIdempotencyKey: false, attempt: 1 }), false);
  assert.equal(shouldRetry({ method: 'PATCH', status: 429, networkError: false, hasIdempotencyKey: false, attempt: 1 }), true);
});

test('attempt cap: at most 3 attempts in total', () => {
  assert.equal(MAX_ATTEMPTS, 3);
  const base = { method: 'GET', status: 503, networkError: false, hasIdempotencyKey: false };
  assert.equal(shouldRetry({ ...base, attempt: 1 }), true);
  assert.equal(shouldRetry({ ...base, attempt: 2 }), true);
  assert.equal(shouldRetry({ ...base, attempt: 3 }), false);
  assert.equal(shouldRetry({ ...base, attempt: 10 }), false);
  assert.equal(shouldRetry({ ...base, attempt: 0 }), false);
  assert.equal(shouldRetry({ ...base, attempt: 1.5 }), false);
});

// ---- Retry-After ------------------------------------------------------------------------------

const NOW = Date.parse('2026-12-20T12:00:00Z');
const now = () => NOW;
const neverRandom = () => {
  throw new Error('random() must not be used when Retry-After is honoured');
};

test('Retry-After delta-seconds is honoured up to 10 s', () => {
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: '0', random: neverRandom, now }), 0);
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: '3', random: neverRandom, now }), 3000);
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: ' 10 ', random: neverRandom, now }), MAX_RETRY_AFTER_MS);
});

test('Retry-After above 10 s gives up (null)', () => {
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: '11', random: neverRandom, now }), null);
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: '60', random: neverRandom, now }), null);
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: 'Sun, 20 Dec 2026 12:01:00 GMT', random: neverRandom, now }), null);
});

test('Retry-After as an HTTP-date (all three RFC 9110 forms)', () => {
  assert.equal(parseRetryAfterMs('Sun, 20 Dec 2026 12:00:05 GMT', now), 5000);
  assert.equal(parseRetryAfterMs('Sunday, 20-Dec-26 12:00:05 GMT', now), 5000);
  assert.equal(parseRetryAfterMs('Sun Dec 20 12:00:05 2026', now) !== null, true);
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: 'Sun, 20 Dec 2026 12:00:07 GMT', random: neverRandom, now }), 7000);
  // A date already past means retry now, not a negative wait.
  assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: 'Sun, 20 Dec 2026 11:00:00 GMT', random: neverRandom, now }), 0);
});

test('garbage Retry-After is ignored and jitter is used instead', () => {
  for (const header of ['soon', '-5', '1.5', '5s', '', '   ', 'Funday, 99 Foo 2026', null, undefined]) {
    assert.equal(parseRetryAfterMs(header, now), null, `parse ${JSON.stringify(header)}`);
    assert.equal(retryDelayMs({ attempt: 1, retryAfterHeader: header, random: () => 0.5, now }), 500, `delay ${JSON.stringify(header)}`);
  }
});

// ---- jitter -----------------------------------------------------------------------------------

test('full jitter stays within [0, min(8000, 500 * 2^attempt))', () => {
  const ceilings = { 1: 1000, 2: 2000, 3: 4000, 4: 8000, 5: 8000, 10: 8000 };
  for (const [attempt, ceiling] of Object.entries(ceilings)) {
    const a = Number(attempt);
    assert.equal(retryDelayMs({ attempt: a, retryAfterHeader: null, random: () => 0 }), 0, `attempt ${a} low`);
    const high = retryDelayMs({ attempt: a, retryAfterHeader: null, random: () => 0.999999 });
    assert.ok(high < ceiling && high >= ceiling - 1, `attempt ${a} high ${high}`);
    assert.equal(retryDelayMs({ attempt: a, retryAfterHeader: null, random: () => 0.5 }), ceiling / 2, `attempt ${a} mid`);
  }
});

// ---- fetchWithRetry wiring, with a fake fetch -----------------------------------------------

function fakeFetch(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  };
  return { fetch, calls };
}

const res = (status, headers = {}) => () => new Response(status === 204 ? null : '{}', { status, headers });
const recordSleep = (sleeps) => async (ms) => {
  sleeps.push(ms);
};

test('fetch wiring: retries a 503 GET and returns the eventual success', async () => {
  const { fetch, calls } = fakeFetch([res(503), res(503, { 'Retry-After': '2' }), res(200)]);
  const sleeps = [];
  const response = await fetchWithRetry('/x', {}, {}, { fetch, sleep: recordSleep(sleeps), random: () => 0.5 });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [500, 2000]);
});

test('fetch wiring: stops at 3 attempts and returns the last failure', async () => {
  const { fetch, calls } = fakeFetch([res(503)]);
  const response = await fetchWithRetry('/x', {}, {}, { fetch, sleep: recordSleep([]), random: () => 0 });
  assert.equal(response.status, 503);
  assert.equal(calls.length, 3);
});

test('fetch wiring: a Retry-After over 10 s returns the 429 at once', async () => {
  const { fetch, calls } = fakeFetch([res(429, { 'Retry-After': '60' }), res(200)]);
  const sleeps = [];
  const response = await fetchWithRetry('/x', { method: 'POST' }, {}, { fetch, sleep: recordSleep(sleeps), random: () => 0 });
  assert.equal(response.status, 429);
  assert.equal(calls.length, 1);
  assert.deepEqual(sleeps, []);
});

test('fetch wiring: the same Idempotency-Key is sent on every attempt', async () => {
  // 429s here; the keyed-POST retry rules themselves are pinned by the shouldRetry tests above.
  const { fetch, calls } = fakeFetch([res(429), res(429), res(201)]);
  const response = await fetchWithRetry(
    '/x',
    { method: 'POST', headers: { Authorization: 'Bearer t' } },
    { idempotencyKey: 'key-123' },
    { fetch, sleep: recordSleep([]), random: () => 0 }
  );
  assert.equal(response.status, 201);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(new Headers(call.init.headers).get('Idempotency-Key'), 'key-123');
    assert.equal(new Headers(call.init.headers).get('Authorization'), 'Bearer t');
  }
});

test('fetch wiring: an unkeyed POST is not resent after a 503 or a network error', async () => {
  const a = fakeFetch([res(503), res(200)]);
  assert.equal((await fetchWithRetry('/x', { method: 'POST' }, {}, { fetch: a.fetch, sleep: recordSleep([]) })).status, 503);
  assert.equal(a.calls.length, 1);
  assert.equal(new Headers(a.calls[0].init.headers).has('Idempotency-Key'), false);

  const b = fakeFetch([new TypeError('network down'), res(200)]);
  await assert.rejects(fetchWithRetry('/x', { method: 'POST' }, {}, { fetch: b.fetch, sleep: recordSleep([]) }), TypeError);
  assert.equal(b.calls.length, 1);
});

test('fetch wiring: a 401 is returned once, untouched, for the caller to refresh the token', async () => {
  const { fetch, calls } = fakeFetch([res(401), res(200)]);
  const sleeps = [];
  const response = await fetchWithRetry('/x', {}, {}, { fetch, sleep: recordSleep(sleeps) });
  assert.equal(response.status, 401);
  assert.equal(calls.length, 1);
  assert.deepEqual(sleeps, []);
});

// Lets every pending promise callback run. setImmediate is left real by the mock.timers calls
// below, so it still yields to the event loop while setTimeout and Date are under test control.
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 'pending', 'fulfilled' or 'rejected' once every callback that can run without time has run. */
async function stateOf(promise) {
  let state = 'pending';
  // Only records the outcome; the caller still awaits the promise itself and sees the rejection.
  promise.then(() => { state = 'fulfilled'; }, () => { state = 'rejected'; });
  await flush();
  return state;
}

test('fetch wiring: abort during the wait stops at once and throws the abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { fetch, calls } = fakeFetch([res(503, { 'Retry-After': '10' }), res(200)]);
  const controller = new AbortController();
  const started = Date.now();
  const pending = fetchWithRetry('/x', {}, { signal: controller.signal }, { fetch });
  setTimeout(() => controller.abort(), 20);
  // The 503 has been answered and the 10 s Retry-After wait has begun.
  assert.equal(await stateOf(pending), 'pending');
  t.mock.timers.tick(20);
  // Settled 20 ms in: the abort ended the wait, with no more time passing.
  assert.equal(await stateOf(pending), 'rejected', 'did not wait out the 10 s Retry-After');
  await assert.rejects(pending, (err) => err instanceof DOMException && err.name === 'AbortError');
  assert.ok(Date.now() - started < 5000, 'did not wait out the 10 s Retry-After');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.signal, controller.signal);
});

test('fetch wiring: an abort rejection from fetch is not retried', async () => {
  const controller = new AbortController();
  controller.abort();
  const { fetch, calls } = fakeFetch([res(200)]);
  await assert.rejects(fetchWithRetry('/x', {}, { signal: controller.signal }, { fetch }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('abortableSleep resolves after the delay and rejects at once on abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeping = abortableSleep(1_000);
  t.mock.timers.tick(999);
  assert.equal(await stateOf(sleeping), 'pending', 'resolved before the delay');
  t.mock.timers.tick(1);
  assert.equal(await stateOf(sleeping), 'fulfilled', 'not resolved at the delay');
  await sleeping;
  const controller = new AbortController();
  const reason = new Error('stop');
  const pending = abortableSleep(60_000, controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, (err) => err === reason);
});

test('fetch wiring: maxAttempts 1 sends once, even for a retryable status', async () => {
  const { fetch, calls } = fakeFetch([res(503), res(200)]);
  const response = await fetchWithRetry('/x', {}, { maxAttempts: 1 }, { fetch, sleep: recordSleep([]) });
  assert.equal(response.status, 503);
  assert.equal(calls.length, 1);
});

test('fetch wiring: maxAttempts 2 stops after the second attempt', async () => {
  const { fetch, calls } = fakeFetch([res(503), res(503), res(200)]);
  const response = await fetchWithRetry('/x', {}, { maxAttempts: 2 }, { fetch, sleep: recordSleep([]), random: () => 0 });
  assert.equal(response.status, 503);
  assert.equal(calls.length, 2);
});

test('fetch wiring: either of two signals aborts the call', async () => {
  const outer = new AbortController();
  const inner = new AbortController();
  const { fetch, calls } = fakeFetch([res(503), res(200)]);
  const sleep = (ms, signal) => { inner.abort(new Error('inner stop')); return abortableSleep(ms, signal); };
  await assert.rejects(
    fetchWithRetry('/x', { signal: inner.signal }, { signal: outer.signal }, { fetch, sleep, random: () => 0.5 }),
    /inner stop/
  );
  assert.equal(calls.length, 1);
});
