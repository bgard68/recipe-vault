// Specification for the maximum age of cached signing keys (api/src/security.ts). During an
// Entra outage the last fetched keys keep working, but only until they are MAX_STALE_MS (24h)
// old; after that the API fails closed, so a key Microsoft revoked cannot stay trusted for a
// whole outage. Runs in its own process, so the cache starts empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyEntraJwt } = require('../dist/security');
const { setEntraEnv, makeToken, metadataFetch } = require('./jwt-fixture');

const FIVE_MINUTES = 5 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

test('cached keys stop being used once they pass the maximum age', async (t) => {
  setEntraEnv();
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const state = { kids: ['k1'] };
  const fetchMock = t.mock.method(globalThis, 'fetch', metadataFetch(state));
  t.mock.method(console, 'warn', () => {});
  const calls = () => fetchMock.mock.callCount();
  const verifyNow = () => verifyEntraJwt(makeToken({ nowMs: Date.now() }));

  assert.equal((await verifyNow())?.userId, 'user-1');
  assert.equal(calls(), 2);

  // Entra goes down. 23 hours later the refresh fails, and the cached keys still work.
  state.failStatus = 503;
  t.mock.timers.tick(23 * ONE_HOUR);
  assert.equal((await verifyNow())?.userId, 'user-1');
  assert.equal(calls(), 3);

  // Past 24 hours: the refresh fails again and the cached keys are no longer accepted.
  t.mock.timers.tick(ONE_HOUR + 1);
  await assert.rejects(verifyNow(), /OIDC discovery \(503\)/);
  assert.equal(calls(), 4);

  // Within the rate-limit window no refresh is attempted, and the too-old keys are still
  // refused rather than used.
  await assert.rejects(verifyNow(), /past their maximum age/);
  assert.equal(calls(), 4);

  // Entra recovers: the next allowed refresh succeeds and tokens verify again.
  delete state.failStatus;
  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal((await verifyNow())?.userId, 'user-1');
  assert.equal(calls(), 6);
});
