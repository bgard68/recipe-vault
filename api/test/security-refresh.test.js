// Specification for verifyEntraJwt's JWKS refresh (api/src/security.ts): an unseen `kid` is
// attacker-controlled, so it may trigger a metadata refetch at most once per 5 minutes, not
// once per request. Runs in its own process, so the module-level metadata cache starts empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyEntraJwt } = require('../dist/security');
const { setEntraEnv, makeToken, metadataFetch } = require('./jwt-fixture');

const FIVE_MINUTES = 5 * 60 * 1000;

test('an unknown kid refetches at most once per refresh interval', async (t) => {
  setEntraEnv();
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const state = { kids: ['k1'] };
  const fetchMock = t.mock.method(globalThis, 'fetch', metadataFetch(state));
  const calls = () => fetchMock.mock.callCount();

  assert.equal((await verifyEntraJwt(makeToken({ nowMs: Date.now() })))?.userId, 'user-1');
  assert.equal(calls(), 2, 'first request fetches discovery + JWKS');

  for (let i = 0; i < 10; i++) {
    assert.equal(await verifyEntraJwt(makeToken({ kid: `unknown-${i}`, nowMs: Date.now() })), null);
  }
  assert.equal(calls(), 2, 'unknown kids inside the interval do not refetch');

  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal(await verifyEntraJwt(makeToken({ kid: 'unknown-a', nowMs: Date.now() })), null);
  assert.equal(calls(), 4, 'one refresh once the interval has passed');
  for (let i = 0; i < 10; i++) {
    assert.equal(await verifyEntraJwt(makeToken({ kid: `unknown-b${i}`, nowMs: Date.now() })), null);
  }
  assert.equal(calls(), 4, 'and no more until the next interval');

  // Key rotation still works: a newly published kid is picked up by the next allowed refresh.
  state.kids = ['k1', 'k2'];
  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal((await verifyEntraJwt(makeToken({ kid: 'k2', nowMs: Date.now() })))?.userId, 'user-1');
  assert.equal(calls(), 6);
});
