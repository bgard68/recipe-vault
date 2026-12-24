import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  IDEMPOTENCY_KEY_PATTERN,
  keyForSubmission,
  newIdempotencyKey,
  stableStringify,
} from '../src/api/idempotencyKey.ts';
import { createRecipeRequest, importRecipesRequest } from '../src/api/recipeRequests.ts';
import { authenticatedFetchJson } from '../src/api/authenticatedFetch.ts';
import { fetchWithRetry } from '../src/api/fetchWithRetry.ts';
import {
  ApiError,
  formSaveErrorMessage,
  isKeyedSaveStillRunning,
  STILL_SAVING_MESSAGE,
  STILL_SAVING_RETRY_MESSAGE,
} from '../src/utils/errors.ts';

// ---- key generation ---------------------------------------------------------------------------

test('newIdempotencyKey makes a fresh key in the accepted format each time', () => {
  const a = newIdempotencyKey();
  const b = newIdempotencyKey();
  assert.match(a, IDEMPOTENCY_KEY_PATTERN);
  assert.match(b, IDEMPOTENCY_KEY_PATTERN);
  assert.notEqual(a, b);
});

test('newIdempotencyKey falls back to getRandomValues when randomUUID is missing', () => {
  const key = newIdempotencyKey({ getRandomValues: (bytes) => bytes.fill(0xab) });
  assert.equal(key, 'ab'.repeat(16));
  assert.match(key, IDEMPOTENCY_KEY_PATTERN);
});

test('newIdempotencyKey refuses to make a key without a cryptographic source', () => {
  assert.throws(() => newIdempotencyKey({}), /No cryptographic random source/);
});

test('newIdempotencyKey rejects a generated value the server would refuse', () => {
  assert.throws(() => newIdempotencyKey({ randomUUID: () => 'short' }), /accepted format/);
  assert.throws(() => newIdempotencyKey({ randomUUID: () => 'has spaces in it, sixteen+' }), /accepted format/);
});

test('the accepted format matches the server: 16-64 of [A-Za-z0-9_-]', () => {
  assert.match('a'.repeat(16), IDEMPOTENCY_KEY_PATTERN);
  assert.match('A_b-9'.repeat(12) + 'abcd', IDEMPOTENCY_KEY_PATTERN);
  assert.doesNotMatch('a'.repeat(15), IDEMPOTENCY_KEY_PATTERN);
  assert.doesNotMatch('a'.repeat(65), IDEMPOTENCY_KEY_PATTERN);
  assert.doesNotMatch('a'.repeat(16) + '\n', IDEMPOTENCY_KEY_PATTERN);
  assert.doesNotMatch('a'.repeat(15) + '.', IDEMPOTENCY_KEY_PATTERN);
});

// ---- the form's key: same input, same key ----------------------------------------------------

test('stableStringify ignores property order at every level', () => {
  const a = stableStringify({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'z' } });
  const b = stableStringify({ a: { c: 'z', d: [1, { x: 1, y: 2 }] }, b: 1 });
  assert.equal(a, b);
  assert.notEqual(stableStringify({ a: [1, 2] }), stableStringify({ a: [2, 1] }), 'array order counts');
});

test('keyForSubmission: same input keeps the key, changed input gets a new one', () => {
  let n = 0;
  const makeKey = () => `key-${String(++n).padStart(16, '0')}`;
  const first = keyForSubmission(null, { title: 'Soup', tags: ['a'] }, makeKey);
  const again = keyForSubmission(first, { tags: ['a'], title: 'Soup' }, makeKey);
  assert.equal(again.key, first.key, 'same content, other order: same key');
  assert.equal(n, 1, 'no new key made');
  const changed = keyForSubmission(again, { title: 'Soup!', tags: ['a'] }, makeKey);
  assert.notEqual(changed.key, first.key);
  const back = keyForSubmission(changed, { title: 'Soup', tags: ['a'] }, makeKey);
  assert.notEqual(back.key, first.key, 'only the last submission is remembered');
  assert.notEqual(keyForSubmission(null, { title: 'Soup', tags: ['a'] }, makeKey).key, first.key, 'after a reset: new key');
});

test('keyForSubmission makes real keys in the accepted format by default', () => {
  assert.match(keyForSubmission(null, { title: 'Soup' }).key, IDEMPOTENCY_KEY_PATTERN);
});

test('the form says "press Create Recipe again" for a new recipe still saving, never for an update', () => {
  const stillRunning = new ApiError('still processing', 409);
  assert.equal(formSaveErrorMessage(stillRunning, true), STILL_SAVING_RETRY_MESSAGE);
  assert.doesNotMatch(STILL_SAVING_RETRY_MESSAGE, /will appear|saved\b/i);
  assert.match(STILL_SAVING_RETRY_MESSAGE, /press Create Recipe again/);
  // On an update, 409 is an edit conflict and keeps the server's message.
  assert.equal(formSaveErrorMessage(stillRunning, false), 'still processing');
  assert.equal(formSaveErrorMessage(new ApiError('Title is required', 400), true), 'Title is required');
  assert.equal(formSaveErrorMessage('not an error', true), 'Could not save recipe.');
});

// ---- create and import requests carry the key -------------------------------------------------

const KEY = '00000000-0000-4000-8000-000000000001';
const INPUT = { title: 'Soup', tags: [], ingredients: [], steps: [] };

test('create sends a keyed POST to /api/recipes', () => {
  const req = createRecipeRequest('https://api.example', INPUT, KEY);
  assert.equal(req.url, 'https://api.example/api/recipes');
  assert.equal(req.init.method, 'POST');
  assert.deepEqual(JSON.parse(req.init.body), INPUT);
  assert.equal(req.options.idempotencyKey, KEY);
});

test('import sends a keyed POST to /api/recipes/import', () => {
  const req = importRecipesRequest('https://api.example', [INPUT], KEY);
  assert.equal(req.url, 'https://api.example/api/recipes/import');
  assert.equal(req.init.method, 'POST');
  assert.deepEqual(JSON.parse(req.init.body), { recipes: [INPUT] });
  assert.equal(req.options.idempotencyKey, KEY);
});

// ---- the key on the wire: retries and the 401 resend ------------------------------------------

function fakeFetch(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (next instanceof Error) throw next;
    return next();
  };
  return { fetch, calls };
}

const res = (status, body = {}) => () => new Response(JSON.stringify(body), { status });
const noSleep = async () => undefined;
const header = (call, name) => new Headers(call.init.headers).get(name);

function tokens(...values) {
  const asked = [];
  const getToken = async (forceRefresh) => {
    asked.push(forceRefresh);
    return values[Math.min(asked.length - 1, values.length - 1)];
  };
  return { getToken, asked };
}

test('create and import send the Idempotency-Key header on the wire', async () => {
  for (const req of [createRecipeRequest('', INPUT, KEY), importRecipesRequest('', [INPUT], KEY)]) {
    const { fetch, calls } = fakeFetch([res(201, { ok: true })]);
    const { getToken } = tokens('t1');
    await authenticatedFetchJson(req.url, req.init, req.options, { getToken, retry: { fetch, sleep: noSleep } });
    assert.equal(calls.length, 1);
    assert.equal(header(calls[0], 'Idempotency-Key'), KEY, req.url);
    assert.equal(header(calls[0], 'Content-Type'), 'application/json');
  }
});

test('the same key goes with every retry and with the resend after a 401 refresh', async () => {
  // 429, 429, then 401 used up the three attempts; the refresh resend carries the same key.
  const { fetch, calls } = fakeFetch([res(429), res(429), res(401), res(201, { id: 'r1' })]);
  const { getToken, asked } = tokens('old-token', 'new-token');
  const req = createRecipeRequest('', INPUT, KEY);
  const body = await authenticatedFetchJson(req.url, req.init, req.options, {
    getToken,
    retry: { fetch, sleep: noSleep, random: () => 0 },
  });
  assert.deepEqual(body, { id: 'r1' });
  assert.equal(calls.length, 4);
  for (const call of calls) assert.equal(header(call, 'Idempotency-Key'), KEY);
  assert.deepEqual(asked, [false, true], 'one forced refresh');
  assert.equal(header(calls[2], 'Authorization'), 'Bearer old-token');
  assert.equal(header(calls[3], 'Authorization'), 'Bearer new-token');
});

test('the resend after a 401 is a single attempt, still keyed', async () => {
  const { fetch, calls } = fakeFetch([res(401), res(429), res(201)]);
  const { getToken } = tokens('old-token', 'new-token');
  const req = importRecipesRequest('', [INPUT], KEY);
  await assert.rejects(
    authenticatedFetchJson(req.url, req.init, req.options, { getToken, retry: { fetch, sleep: noSleep } }),
    (err) => err instanceof ApiError && err.status === 429
  );
  assert.equal(calls.length, 2);
  assert.equal(header(calls[1], 'Idempotency-Key'), KEY);
});

test('a 422 on a keyed POST (key reused with another body) is surfaced, never retried', async () => {
  const { fetch, calls } = fakeFetch([res(422, { error: 'Idempotency-Key reused with a different request' }), res(201)]);
  const { getToken } = tokens('t1');
  const req = createRecipeRequest('', INPUT, KEY);
  await assert.rejects(
    authenticatedFetchJson(req.url, req.init, req.options, { getToken, retry: { fetch, sleep: noSleep } }),
    (err) => err instanceof ApiError && err.status === 422 && /different request/.test(err.message)
  );
  assert.equal(calls.length, 1);
});

test('a keyed POST is resent with the same key after 502/503/504/409 and a network error', async () => {
  for (const failure of [res(502), res(503), res(504), res(409), new TypeError('network down')]) {
    const { fetch, calls } = fakeFetch([failure, res(201)]);
    const response = await fetchWithRetry('/x', { method: 'POST' }, { idempotencyKey: KEY }, { fetch, sleep: noSleep, random: () => 0 });
    assert.equal(response.status, 201);
    assert.equal(calls.length, 2, String(failure));
    for (const call of calls) assert.equal(header(call, 'Idempotency-Key'), KEY);
  }
});

test('a keyed save still answering 409 after the last attempt reads as "still saving"', async () => {
  const { fetch, calls } = fakeFetch([res(409, { error: 'Request with this key is still being processed' })]);
  const { getToken } = tokens('t1');
  const req = importRecipesRequest('', [INPUT], KEY);
  const err = await authenticatedFetchJson(req.url, req.init, req.options, {
    getToken,
    retry: { fetch, sleep: noSleep, random: () => 0 },
  }).then(
    () => assert.fail('expected a 409 rejection'),
    (e) => e
  );
  assert.equal(calls.length, 3);
  assert.equal(isKeyedSaveStillRunning(err), true);
  assert.match(STILL_SAVING_MESSAGE, /^Still saving/);
  for (const other of [new ApiError('x', 422), new ApiError('x', 500), new ApiError('x', 404), new Error('x'), undefined]) {
    assert.equal(isKeyedSaveStillRunning(other), false, String(other?.status ?? other));
  }
});

test('an unkeyed POST still retries only on 429', async () => {
  for (const status of [409, 422, 502, 503, 504]) {
    const { fetch, calls } = fakeFetch([res(status), res(201)]);
    const response = await fetchWithRetry('/x', { method: 'POST' }, {}, { fetch, sleep: noSleep });
    assert.equal(response.status, status);
    assert.equal(calls.length, 1, `${status}`);
  }
  const net = fakeFetch([new TypeError('network down'), res(201)]);
  await assert.rejects(fetchWithRetry('/x', { method: 'POST' }, {}, { fetch: net.fetch, sleep: noSleep }), TypeError);
  assert.equal(net.calls.length, 1);

  const throttled = fakeFetch([res(429), res(201)]);
  const ok = await fetchWithRetry('/x', { method: 'POST' }, {}, { fetch: throttled.fetch, sleep: noSleep, random: () => 0 });
  assert.equal(ok.status, 201);
  assert.equal(throttled.calls.length, 2);
});
