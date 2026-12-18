// Specification for verifyEntraJwt's error handling (api/src/security.ts), run against
// the compiled output. A malformed token is "not signed in" (null); failing to reach the
// tenant's OIDC metadata is an outage and must surface as an error, not as signed out.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyEntraJwt } = require('../dist/security');

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

test.beforeEach(() => {
  process.env.ENTRA_AUTHORITY = 'https://login.invalid/tenant/v2.0';
});

test('a token whose header is not JSON is null, without contacting Entra', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('fetch must not be called');
  });
  const token = `${Buffer.from('not json').toString('base64url')}.${b64url({})}.sig`;
  assert.equal(await verifyEntraJwt(token), null);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('an Entra metadata outage throws instead of returning null', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 503 }));
  const token = `${b64url({ alg: 'RS256', kid: 'k1' })}.${b64url({})}.sig`;
  await assert.rejects(verifyEntraJwt(token), /OIDC discovery \(503\)/);
});
