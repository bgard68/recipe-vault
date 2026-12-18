// Specification for verifyEntraJwt's stale-if-error behaviour (api/src/security.ts): once
// signing keys have been fetched, an Entra outage during a refresh keeps verifying tokens
// against the cached keys instead of failing every request. (With no cache at all, an outage
// still throws: see security.test.js.) Runs in its own process, so the cache starts empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyEntraJwt } = require('../dist/security');
const { setEntraEnv, makeToken, metadataFetch } = require('./jwt-fixture');

const FIVE_MINUTES = 5 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

test('a failed refresh falls back to the cached keys', async (t) => {
  setEntraEnv();
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const state = { kids: ['k1'] };
  const fetchMock = t.mock.method(globalThis, 'fetch', metadataFetch(state));
  const warn = t.mock.method(console, 'warn', () => {});
  const calls = () => fetchMock.mock.callCount();

  assert.equal((await verifyEntraJwt(makeToken({ nowMs: Date.now() })))?.userId, 'user-1');
  assert.equal(calls(), 2);

  // Cache expires, and Entra is down when the refresh is attempted.
  state.failStatus = 503;
  t.mock.timers.tick(ONE_HOUR + 1);
  assert.equal((await verifyEntraJwt(makeToken({ nowMs: Date.now() })))?.userId, 'user-1');
  assert.equal(calls(), 3, 'the refresh was attempted');
  assert.equal(warn.mock.callCount(), 1, 'the fallback is logged');

  // Still fail-closed: a bad signature is rejected with the cached keys too.
  assert.equal(await verifyEntraJwt(makeToken({ nowMs: Date.now(), signature: 'AAAA' })), null);

  // The failed attempt counts toward the rate limit: no refetch storm during the outage.
  assert.equal((await verifyEntraJwt(makeToken({ nowMs: Date.now() })))?.userId, 'user-1');
  assert.equal(await verifyEntraJwt(makeToken({ kid: 'unknown', nowMs: Date.now() })), null);
  assert.equal(calls(), 3);

  // An unknown kid after the interval retries, fails, and is simply not found (null, no throw).
  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal(await verifyEntraJwt(makeToken({ kid: 'unknown', nowMs: Date.now() })), null);
  assert.equal(calls(), 4);
});
