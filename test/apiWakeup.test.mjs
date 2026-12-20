import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_WAKE_BUDGET_MS, waitForApi } from '../src/api/apiWakeup.ts';

// A fake clock: sleeping and slow checks move time forward instead of waiting.
function fakeClock() {
  let time = 0;
  const sleeps = [];
  return {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    sleeps,
  };
}

// Answers "not yet" for the first `failures` checks, then "available".
function probeAvailableAfter(failures, clock, checkMs = 0) {
  let calls = 0;
  const probe = async () => {
    calls += 1;
    clock.advance(checkMs);
    return { apiAvailable: calls > failures, call: calls };
  };
  return { probe, calls: () => calls };
}

const isAvailable = (r) => r.apiAvailable;

test('available on the first check: no waiting, no waking message', async () => {
  const clock = fakeClock();
  const { probe, calls } = probeAvailableAfter(0, clock);
  let waiting = 0;
  const result = await waitForApi({ probe, isAvailable, onWaiting: () => waiting++, now: clock.now, sleep: clock.sleep });
  assert.equal(result.apiAvailable, true);
  assert.equal(calls(), 1);
  assert.deepEqual(clock.sleeps, []);
  assert.equal(waiting, 0);
});

test('wakes on the third check: shows the waking message once and backs off', async () => {
  const clock = fakeClock();
  const { probe, calls } = probeAvailableAfter(2, clock);
  let waiting = 0;
  const result = await waitForApi({ probe, isAvailable, onWaiting: () => waiting++, now: clock.now, sleep: clock.sleep });
  assert.equal(result.apiAvailable, true);
  assert.equal(calls(), 3);
  assert.deepEqual(clock.sleeps, [2000, 4000]);
  assert.equal(waiting, 1);
});

test('a cold start of about a minute is waited out (the old 30-second limit gave up)', async () => {
  const clock = fakeClock();
  // Each check hangs 5 seconds; the API answers once about 60 seconds have passed.
  const probe = async () => {
    clock.advance(5000);
    return { apiAvailable: clock.now() >= 60_000 };
  };
  const result = await waitForApi({ probe, isAvailable, now: clock.now, sleep: clock.sleep });
  assert.equal(result.apiAvailable, true);
  assert.ok(clock.now() >= 60_000 && clock.now() <= API_WAKE_BUDGET_MS + 5000, `ended at ${clock.now()} ms`);
});

test('never available: stops at the 90-second budget and returns the last failure', async () => {
  const clock = fakeClock();
  const { probe, calls } = probeAvailableAfter(Infinity, clock);
  let waiting = 0;
  const result = await waitForApi({ probe, isAvailable, onWaiting: () => waiting++, now: clock.now, sleep: clock.sleep });
  assert.equal(result.apiAvailable, false);
  assert.equal(clock.now(), API_WAKE_BUDGET_MS);
  // 2 + 4 + 8 + 15 x 5 = 89 seconds, then the last pause is cut to the 1 second left.
  assert.deepEqual(clock.sleeps, [2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000, 1000]);
  assert.equal(calls(), clock.sleeps.length + 1);
  assert.equal(waiting, 1);
});

test('time spent inside slow checks counts against the budget', async () => {
  const clock = fakeClock();
  const { probe } = probeAvailableAfter(Infinity, clock, 30_000);
  await waitForApi({ probe, isAvailable, now: clock.now, sleep: clock.sleep });
  // Checks of 30 s each: the loop must stop soon after 90 s, not run 9 checks (over 4 minutes).
  assert.ok(clock.now() <= API_WAKE_BUDGET_MS + 30_000, `ended at ${clock.now()} ms`);
  assert.ok(clock.sleeps.length <= 3, `slept ${clock.sleeps.length} times`);
});
