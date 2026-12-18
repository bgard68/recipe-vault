// Specification for verifyEntraJwt's signature check (api/src/security.ts): with a valid JWKS
// served, a token whose signature is empty, too short or oversized is rejected with null,
// never by throwing out of crypto.verify. Runs in its own process, so its metadata cache
// is independent of the other security test files.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyEntraJwt } = require('../dist/security');
const { setEntraEnv, makeToken, metadataFetch } = require('./jwt-fixture');

test.beforeEach(() => setEntraEnv());

test('a correctly signed token verifies (control for the cases below)', async (t) => {
  t.mock.method(globalThis, 'fetch', metadataFetch({}));
  const claims = await verifyEntraJwt(makeToken());
  assert.equal(claims?.userId, 'user-1');
});

for (const [label, signature] of [
  ['empty', ''],
  ['short', Buffer.alloc(3, 1).toString('base64url')],
  ['oversized', Buffer.alloc(4096, 1).toString('base64url')],
  ['wrong-length garbage', 'not-a-signature'],
]) {
  test(`a token with a signature that is ${label} is null, not an error`, async (t) => {
    t.mock.method(globalThis, 'fetch', metadataFetch({}));
    assert.equal(await verifyEntraJwt(makeToken({ signature })), null);
  });
}

test('a token signed by a different key with the same kid is null', async (t) => {
  t.mock.method(globalThis, 'fetch', metadataFetch({}));
  const crypto = require('node:crypto');
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const [h, p] = makeToken().split('.');
  const forged = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), other).toString('base64url');
  assert.equal(await verifyEntraJwt(`${h}.${p}.${forged}`), null);
});
