import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, isAlreadyGone, isSessionExpired } from '../src/utils/errors.ts';

test('a 401 from the API means the session expired', () => {
  assert.equal(isSessionExpired(new ApiError('Unauthorized', 401)), true);
});

test('other API failures do not sign the user out', () => {
  for (const status of [400, 403, 404, 409, 429, 500, 502, 503, 504]) {
    assert.equal(isSessionExpired(new ApiError('failed', status)), false, `status ${status}`);
  }
});

test('network and other errors do not sign the user out', () => {
  assert.equal(isSessionExpired(new TypeError('Failed to fetch')), false);
  assert.equal(isSessionExpired(new Error('Request failed (401)')), false);
  assert.equal(isSessionExpired(undefined), false);
});

test('ApiError keeps its message and status', () => {
  const err = new ApiError('Too many requests', 429);
  assert.ok(err instanceof Error);
  assert.equal(err.message, 'Too many requests');
  assert.equal(err.status, 429);
  assert.equal(err.name, 'ApiError');
});

test('only a 404 ApiError counts as already gone', () => {
  assert.equal(isAlreadyGone(new ApiError('Not found', 404)), true);
  assert.equal(isAlreadyGone(new ApiError('Server error', 500)), false);
  assert.equal(isAlreadyGone(new ApiError('Conflict', 409)), false);
  assert.equal(isAlreadyGone(new Error('404')), false);
  assert.equal(isAlreadyGone(undefined), false);
});
