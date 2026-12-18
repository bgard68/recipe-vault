// Shared fixture for the verifyEntraJwt tests: a throwaway RSA key generated per process,
// a fake tenant at https://login.invalid, and a fetch mock that serves its OIDC metadata.
// Not a test file itself (no .test.js suffix), so `node --test` does not run it directly.
const crypto = require('node:crypto');

const AUTHORITY = 'https://login.invalid/tenant/v2.0';
const JWKS_URI = 'https://login.invalid/tenant/discovery/v2.0/keys';
const CLIENT_ID = 'test-client-id';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = publicKey.export({ format: 'jwk' });

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

function setEntraEnv() {
  process.env.ENTRA_AUTHORITY = AUTHORITY;
  process.env.ENTRA_CLIENT_ID = CLIENT_ID;
}

/** Signs a token with the fixture key; `signature` overrides the real signature. */
function makeToken({ kid = 'k1', nowMs = Date.now(), signature } = {}) {
  const header = b64url({ alg: 'RS256', kid, typ: 'JWT' });
  const payload = b64url({
    iss: AUTHORITY,
    aud: CLIENT_ID,
    oid: 'user-1',
    name: 'Test User',
    exp: Math.floor(nowMs / 1000) + 10 * 60 * 60,
  });
  const sig =
    signature !== undefined
      ? signature
      : crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

/** A fetch mock serving discovery + JWKS for the given kids, or failing with `failStatus`. */
function metadataFetch(state) {
  return async (url) => {
    if (state.failStatus) return { ok: false, status: state.failStatus };
    if (String(url) === `${AUTHORITY}/.well-known/openid-configuration`) {
      return { ok: true, status: 200, json: async () => ({ issuer: AUTHORITY, jwks_uri: JWKS_URI }) };
    }
    if (String(url) === JWKS_URI) {
      const keys = (state.kids ?? ['k1']).map((kid) => ({ ...publicJwk, kid, use: 'sig', alg: 'RS256' }));
      return { ok: true, status: 200, json: async () => ({ keys }) };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

module.exports = { AUTHORITY, setEntraEnv, makeToken, metadataFetch };
