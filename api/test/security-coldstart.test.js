// Specification for fetching Entra metadata when nothing is cached yet (api/src/security.ts):
// after a failed attempt, requests fail at once instead of each starting another fetch, and
// a retry is allowed again after 30 seconds. Runs in its own process, so the cache is empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyEntraJwt } = require('../dist/security');
const { setEntraEnv, makeToken, metadataFetch } = require('./jwt-fixture');

test('cold-start fetches are rate-limited during an outage', async (t) => {
  setEntraEnv();
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const state = { kids: ['k1'], failStatus: 503 };
  const fetchMock = t.mock.method(globalThis, 'fetch', metadataFetch(state));
  const calls = () => fetchMock.mock.callCount();
  const verifyNow = () => verifyEntraJwt(makeToken({ nowMs: Date.now() }));

  await assert.rejects(verifyNow(), /OIDC discovery \(503\)/);
  assert.equal(calls(), 1);

  // Within 30 seconds: no new fetch, each request fails at once.
  for (let i = 0; i < 5; i++) {
    await assert.rejects(verifyNow(), /not available yet/);
  }
  assert.equal(calls(), 1);

  // After 30 seconds a retry is allowed; Entra is back, so it succeeds.
  delete state.failStatus;
  t.mock.timers.tick(30 * 1000);
  assert.equal((await verifyNow())?.userId, 'user-1');
  assert.equal(calls(), 3);
});
