// The per-attempt time limit on API requests: a hung attempt is aborted and falls into the retry
// policy, and the API's long wake-up still fits. npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_PROBE_TIMEOUT_MS, API_WAKE_BUDGET_MS, waitForApi } from '../src/api/apiWakeup.ts';
import { authenticatedFetchJson } from '../src/api/authenticatedFetch.ts';
import { fetchWithRetry } from '../src/api/fetchWithRetry.ts';
import { API_ATTEMPT_TIMEOUT_MS, MAX_ATTEMPTS } from '../src/api/retryPolicy.ts';
import { RequestTimeoutError } from '../src/utils/errors.ts';

// A fetch that never answers on its own: it settles only when the request's signal aborts, with
// the signal's reason, as the real fetch does.
const hang = (url, init) =>
  new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });

const ok = (body = {}) => new Response(JSON.stringify(body), { status: 200 });
const noSleep = async () => undefined;

// Virtual time. mock.timers controls setTimeout and Date, but not AbortSignal.timeout, which
// runs on Node's internal timers; so the test swaps AbortSignal.timeout for a stand-in built on
// the mocked setTimeout that aborts with the same reason (a TimeoutError DOMException). The last
// test checks the stand-in against the real AbortSignal.timeout.
const timeoutReason = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

function fakeTimeoutSignal(ms) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(timeoutReason()), ms);
  return controller.signal;
}

function useVirtualTime(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(AbortSignal, 'timeout', fakeTimeoutSignal);
}

// Lets every pending promise callback run; setImmediate is left real by useVirtualTime.
const flush = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Advances virtual time stepMs at a time, letting callbacks run between steps, until the promise
 * settles; fails instead of hanging when it has not settled within maxSteps. Returns the promise.
 */
async function settle(t, promise, stepMs, maxSteps = 100) {
  let settled = false;
  // Only records that it settled; the caller awaits the promise itself and sees any rejection.
  promise.then(() => { settled = true; }, () => { settled = true; });
  for (let step = 0; step < maxSteps && !settled; step++) {
    await flush();
    if (!settled) t.mock.timers.tick(stepMs);
  }
  await flush();
  assert.ok(settled, `still pending after ${maxSteps * stepMs} ms of virtual time`);
  return promise;
}

function scripted(steps) {
  const calls = [];
  const fetch = (url, init) => {
    calls.push({ url, init });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    return step === 'hang' ? hang(url, init) : Promise.resolve(step());
  };
  return { fetch, calls };
}

test('a hung attempt is aborted and retried, and the retry can succeed', async (t) => {
  useVirtualTime(t);
  const { fetch, calls } = scripted(['hang', () => ok({ fine: true })]);
  const response = await settle(t, fetchWithRetry('/x', { method: 'PUT' }, { attemptTimeoutMs: 20 }, { fetch, sleep: noSleep }), 20);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
});

test('timeout on every attempt: retried up to the cap, then a RequestTimeoutError', async (t) => {
  useVirtualTime(t);
  const { fetch, calls } = scripted(['hang']);
  await assert.rejects(
    settle(t, fetchWithRetry('/x', {}, { attemptTimeoutMs: 20 }, { fetch, sleep: noSleep }), 20),
    (err) => err instanceof RequestTimeoutError && err.cause?.name === 'TimeoutError'
  );
  assert.equal(calls.length, MAX_ATTEMPTS);
});

test('a timed-out keyed POST is resent with the same Idempotency-Key', async (t) => {
  useVirtualTime(t);
  const { fetch, calls } = scripted(['hang', () => new Response('{}', { status: 201 })]);
  const response = await settle(
    t,
    fetchWithRetry(
      '/x',
      { method: 'POST' },
      { attemptTimeoutMs: 20, idempotencyKey: 'key-abcdefghijklmnop' },
      { fetch, sleep: noSleep }
    ),
    20
  );
  assert.equal(response.status, 201);
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(new Headers(call.init.headers).get('Idempotency-Key'), 'key-abcdefghijklmnop');
});

test('a timed-out unkeyed POST is not resent (it may have been applied)', async (t) => {
  useVirtualTime(t);
  const { fetch, calls } = scripted(['hang', () => ok()]);
  await assert.rejects(
    settle(t, fetchWithRetry('/x', { method: 'POST' }, { attemptTimeoutMs: 20 }, { fetch, sleep: noSleep }), 20),
    RequestTimeoutError
  );
  assert.equal(calls.length, 1);
});

test("the caller's own abort still wins over the attempt timer and is not retried", async (t) => {
  useVirtualTime(t);
  const controller = new AbortController();
  const { fetch, calls } = scripted(['hang']);
  const pending = fetchWithRetry('/x', {}, { signal: controller.signal, attemptTimeoutMs: 10_000 }, { fetch, sleep: noSleep });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(settle(t, pending, 10), (err) => err instanceof DOMException && err.name === 'AbortError');
  assert.equal(calls.length, 1);
});

// The test above aborts long before the attempt timer, so it passes whatever the catch checks
// first. Here both fire in the same tick, the caller's abort first, so by the time the attempt's
// rejection is handled the caller's signal and the timer are both aborted. Checking the timer
// first would turn the caller's abort into a RequestTimeoutError (unkeyed POST) or a retry wait
// (GET).
for (const method of ['GET', 'POST']) {
  test(`${method}: when the caller's abort and the attempt timer fire together, the abort wins`, async (t) => {
    // useVirtualTime, with the stand-in recorded so the test can see that the timer fired.
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const timers = [];
    t.mock.method(AbortSignal, 'timeout', (ms) => {
      const signal = fakeTimeoutSignal(ms);
      timers.push(signal);
      return signal;
    });
    const controller = new AbortController();
    // Scheduled before the request starts, so at the shared deadline it runs before the timer.
    setTimeout(() => controller.abort(), 20);
    const waits = [];
    const sleep = async (ms) => {
      waits.push(ms);
    };
    const { fetch, calls } = scripted(['hang']);
    const pending = fetchWithRetry('/x', { method }, { signal: controller.signal, attemptTimeoutMs: 20 }, { fetch, sleep });

    await assert.rejects(settle(t, pending, 20), (err) => {
      assert.equal(err, controller.signal.reason, "the caller's own abort reason is thrown");
      return true;
    });
    assert.equal(timers.length, 1);
    assert.equal(timers[0].aborted, true, 'the attempt timer fired too');
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, [], 'no retry wait is started after the caller aborted');
  });
}

test('authenticated API calls get the per-attempt limit by default: a hung save ends in an error', async (t) => {
  useVirtualTime(t);
  const { fetch, calls } = scripted(['hang']);
  const started = Date.now();
  await assert.rejects(
    settle(
      t,
      authenticatedFetchJson('/api/recipes/r1', { method: 'PUT', body: '{}' }, { attemptTimeoutMs: 20 }, {
        getToken: async () => 'token',
        retry: { fetch, sleep: noSleep },
      }),
      20
    ),
    RequestTimeoutError
  );
  assert.equal(calls.length, MAX_ATTEMPTS);
  assert.ok(Date.now() - started < 5000);
  // And without an explicit limit every attempt still carries an abort signal (the default).
  const second = scripted([() => ok()]);
  await authenticatedFetchJson('/api/recipes', undefined, {}, {
    getToken: async () => null,
    retry: { fetch: second.fetch, sleep: noSleep },
  });
  assert.ok(second.calls[0].init.signal instanceof AbortSignal);
});

test('the limit is the health probe timeout, and the retries span the whole wake-up budget', () => {
  assert.equal(API_ATTEMPT_TIMEOUT_MS, API_PROBE_TIMEOUT_MS);
  assert.ok(MAX_ATTEMPTS * API_ATTEMPT_TIMEOUT_MS >= API_WAKE_BUDGET_MS);
});

test('a GET to an API still waking (two hung attempts) succeeds on the third', async (t) => {
  useVirtualTime(t);
  const { fetch, calls } = scripted(['hang', 'hang', () => ok({ recipes: [] })]);
  const response = await settle(t, fetchWithRetry('/api/recipes', {}, { attemptTimeoutMs: 20 }, { fetch, sleep: noSleep }), 20);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
});

test('the sign-in wake-up wait is untouched: it still waits out a cold start past one attempt limit', async () => {
  // waitForApi has its own probe loop and budget, independent of the request limit above.
  let clock = 0;
  const probes = [];
  const result = await waitForApi({
    probe: async () => {
      probes.push(clock);
      clock += 1000;
      return { apiAvailable: clock > API_ATTEMPT_TIMEOUT_MS * 2 };
    },
    isAvailable: (r) => r.apiAvailable,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  assert.equal(result.apiAvailable, true);
  assert.ok(clock > API_ATTEMPT_TIMEOUT_MS * 2);
  assert.ok(clock <= API_WAKE_BUDGET_MS + 1000);
});

test('the virtual-time stand-in aborts like the real AbortSignal.timeout', async () => {
  // Real timers here: waits for the real signal's abort event, however long that takes.
  // AbortSignal.timeout's timer does not keep Node's event loop alive (checked on Node 24: a
  // script that only waits on one exits without the abort firing), so the test runner could see
  // an empty loop and cancel the test before the signal aborts. This interval holds the loop open
  // until it does; it is cleared either way.
  const real = AbortSignal.timeout(0);
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await new Promise((resolve) => real.addEventListener('abort', resolve, { once: true }));
  } finally {
    clearInterval(keepAlive);
  }
  assert.ok(real.reason instanceof DOMException);
  assert.equal(timeoutReason().name, real.reason.name);
  assert.equal(timeoutReason().message, real.reason.message);
});
