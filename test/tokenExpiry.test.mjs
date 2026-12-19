import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeJwtExpiry, sentTokenExpiry } from '../src/api/tokenExpiry.ts';

// Unsigned test JWTs: only the payload segment matters to the code under test.
const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url');
const jwt = (payload) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(payload))}.sig`;

const ID_EXP = 1_900_000_000;
const ID_EXP_ISO = new Date(ID_EXP * 1000).toISOString();
const ACCESS_EXPIRES_ON = new Date('2026-06-01T12:00:00.000Z');

test('access token sent with expiresOn: shows expiresOn', () => {
  assert.equal(sentTokenExpiry(true, jwt({ exp: ID_EXP }), ACCESS_EXPIRES_ON), ACCESS_EXPIRES_ON.toISOString());
});

test('ID token sent: ignores the access token expiresOn and shows the ID token exp', () => {
  assert.equal(sentTokenExpiry(false, jwt({ exp: ID_EXP }), ACCESS_EXPIRES_ON), ID_EXP_ISO);
});

test('access token sent but expiresOn missing: decodes the sent token', () => {
  assert.equal(sentTokenExpiry(true, jwt({ exp: ID_EXP }), null), ID_EXP_ISO);
  assert.equal(sentTokenExpiry(true, jwt({ exp: ID_EXP }), undefined), ID_EXP_ISO);
});

test('malformed token: null', () => {
  assert.equal(decodeJwtExpiry('a.!!!not-base64!!!.c'), null);
  assert.equal(decodeJwtExpiry(`a.${b64url('not json')}.c`), null);
  assert.equal(decodeJwtExpiry('no-dots'), null);
  assert.equal(sentTokenExpiry(false, 'a.!!!not-base64!!!.c', ACCESS_EXPIRES_ON), null);
});

test('payload without exp: null', () => {
  assert.equal(decodeJwtExpiry(jwt({ sub: 'u1' })), null);
  assert.equal(sentTokenExpiry(false, jwt({ exp: 'soon' }), null), null);
});
