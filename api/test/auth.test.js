// Specification for resolveAuthenticatedUser (api/src/auth.ts), run against the
// compiled output: `npm test` builds first, then runs `node --test test/`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveAuthenticatedUser } = require('../dist/auth');

const ENV_KEYS = [
  'LOCAL_DEV_AUTH_BYPASS',
  'AZURE_FUNCTIONS_ENVIRONMENT',
  'WEBSITE_SITE_NAME',
  'ENTRA_AUTHORITY',
  'ENTRA_CLIENT_ID',
];

function request(headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { headers: { get: (name) => map.get(name.toLowerCase()) ?? null } };
}

async function withEnv(env, fn) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const LOCAL_DEV = { LOCAL_DEV_AUTH_BYPASS: 'true', AZURE_FUNCTIONS_ENVIRONMENT: 'Development' };
const ENTRA = { ENTRA_AUTHORITY: 'https://login.invalid/tenant/v2.0', ENTRA_CLIENT_ID: 'client' };

const forgedPrincipal = Buffer.from(
  JSON.stringify({ userId: 'victim', userDetails: 'victim', userRoles: ['anonymous', 'authenticated'] })
).toString('base64');

test('a forged x-ms-client-principal header is not trusted', () =>
  withEnv({}, async () => {
    const user = await resolveAuthenticatedUser(request({ 'x-ms-client-principal': forgedPrincipal }));
    assert.equal(user.isAuthenticated, false);
    assert.equal(user.userId, '');
  }));

test('a forged header is not trusted on an Azure host with Entra configured', () =>
  withEnv({ ...ENTRA, WEBSITE_SITE_NAME: 'recipe-vault-api' }, async () => {
    const user = await resolveAuthenticatedUser(request({ 'x-ms-client-principal': forgedPrincipal }));
    assert.equal(user.isAuthenticated, false);
  }));

test('a malformed bearer token is anonymous and does not fall through to the bypass', () =>
  withEnv({ ...ENTRA, ...LOCAL_DEV }, async () => {
    const user = await resolveAuthenticatedUser(request({ authorization: 'Bearer not-a-jwt' }));
    assert.equal(user.isAuthenticated, false);
  }));

test('the dev bypass works locally when flag and Development environment are both set', () =>
  withEnv(LOCAL_DEV, async () => {
    const user = await resolveAuthenticatedUser(request());
    assert.equal(user.isAuthenticated, true);
    assert.equal(user.userId, 'local-dev-user');
  }));

test('the dev bypass is off without AZURE_FUNCTIONS_ENVIRONMENT=Development', () =>
  withEnv({ LOCAL_DEV_AUTH_BYPASS: 'true' }, async () => {
    const user = await resolveAuthenticatedUser(request());
    assert.equal(user.isAuthenticated, false);
  }));

test('the dev bypass is off in a non-Development environment', () =>
  withEnv({ LOCAL_DEV_AUTH_BYPASS: 'true', AZURE_FUNCTIONS_ENVIRONMENT: 'Production' }, async () => {
    const user = await resolveAuthenticatedUser(request());
    assert.equal(user.isAuthenticated, false);
  }));

test('the dev bypass is off on an Azure host even with the flag and Development set', () =>
  withEnv({ ...LOCAL_DEV, WEBSITE_SITE_NAME: 'recipe-vault-api' }, async () => {
    const user = await resolveAuthenticatedUser(request());
    assert.equal(user.isAuthenticated, false);
  }));
