// Optimistic concurrency on the wire: versions are read from responses, sent back in If-Match,
// and a 412 carries the current version. npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authenticatedFetch, parseEtag } from '../src/api/authenticatedFetch.ts';
import { deleteRecipeRequest, getRecipeRequest, updateRecipeRequest } from '../src/api/recipeRequests.ts';
import { parseEtagMap, RecipeVersions } from '../src/api/recipeVersions.ts';
import { deleteRecipe, replaceApiDependenciesForTests, updateRecipe } from '../src/api/recipesApi.ts';
import { resolveRetriedConflict, sentFieldsMatch } from '../src/api/retriedConflict.ts';
import { ApiError, isPreconditionFailed } from '../src/utils/errors.ts';

const noSleep = async () => undefined;
const json = (status, body, headers = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function scripted(steps) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step();
  };
  return { fetch, calls };
}

const deps = (fetch) => ({ getToken: async () => 'token', retry: { fetch, sleep: noSleep, random: () => 0 } });

const RECIPE = {
  id: 'r1',
  userId: 'u1',
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 3,
  favorite: false,
  tags: ['quick'],
  ingredients: [{ id: 'i1', amount: '1', unit: 'cup', item: 'water' }],
  steps: ['Boil.'],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

test('PUT and DELETE carry If-Match when a version is known', () => {
  const put = updateRecipeRequest('https://api', 'r 1', { rating: 4 }, '"v7"');
  assert.equal(put.url, 'https://api/api/recipes/r%201');
  assert.equal(put.init.method, 'PUT');
  assert.equal(new Headers(put.init.headers).get('If-Match'), '"v7"');
  const del = deleteRecipeRequest('https://api', 'r1', '"v7"');
  assert.equal(del.init.method, 'DELETE');
  assert.equal(new Headers(del.init.headers).get('If-Match'), '"v7"');
});

test('with no known version, PUT and DELETE go unconditionally, as before', () => {
  assert.equal(new Headers(updateRecipeRequest('', 'r1', {}, undefined).init.headers).has('If-Match'), false);
  assert.equal(new Headers(deleteRecipeRequest('', 'r1', undefined).init.headers).has('If-Match'), false);
  assert.equal(getRecipeRequest('', 'r1').init.method, 'GET');
});

test('parseEtag keeps well-formed entity tags exactly and rejects anything else', () => {
  assert.equal(parseEtag('"00000000-0000-0000-abcd-000000000000"'), '"00000000-0000-0000-abcd-000000000000"');
  assert.equal(parseEtag('W/"weak"'), 'W/"weak"');
  for (const bad of [null, undefined, 42, '', 'unquoted', '"a"b"', '"line\r\nbreak"', `"${'x'.repeat(300)}"`]) {
    assert.equal(parseEtag(bad), null, String(bad));
  }
});

test('parseEtagMap: a missing or malformed etags field means "no versions known"', () => {
  for (const bad of [undefined, null, 'x', 7, ['"a"'], true]) assert.equal(parseEtagMap(bad).size, 0);
  const map = parseEtagMap({ r1: '"a"', r2: 'not-an-etag', r3: 5, '': '"b"', ['x'.repeat(201)]: '"c"', __proto__x: '"d"' });
  assert.deepEqual([...map], [['r1', '"a"'], ['__proto__x', '"d"']]);
});

test('RecipeVersions: set, forget on a null etag, merge, recordEach, replaceAll, delete', () => {
  const v = new RecipeVersions();
  v.set('a', '"1"');
  v.set('b', '"2"');
  v.set('b', null);
  assert.equal(v.get('b'), undefined);
  v.merge(new Map([['c', '"3"']]));
  v.recordEach([{ id: 'a' }, { id: 'd' }], new Map([['d', '"4"']]));
  assert.equal(v.get('a'), undefined, 'a recipe re-sent without a version forgets the stale one');
  assert.equal(v.get('c'), '"3"');
  assert.equal(v.get('d'), '"4"');
  v.replaceAll(new Map([['e', '"5"']]));
  assert.equal(v.size, 1);
  v.delete('e');
  assert.equal(v.size, 0);
});

test('a successful response returns its ETag with the body', async () => {
  const { fetch } = scripted([json(200, RECIPE, { ETag: '"v2"' })]);
  const result = await authenticatedFetch('/api/recipes/r1', { method: 'PUT', body: '{}' }, {}, deps(fetch));
  assert.equal(result.etag, '"v2"');
  assert.equal(result.body.id, 'r1');
});

test('a 412 becomes an ApiError carrying the current ETag and the server message', async () => {
  const { fetch, calls } = scripted([json(412, { error: 'The recipe was changed.' }, { ETag: '"v9"' })]);
  const err = await authenticatedFetch('/api/recipes/r1', { method: 'PUT', body: '{}', headers: { 'If-Match': '"v1"' } }, {}, deps(fetch)).catch((e) => e);
  assert.ok(isPreconditionFailed(err));
  assert.equal(err.etag, '"v9"');
  assert.equal(err.retried, false);
  assert.equal(err.message, 'The recipe was changed.');
  assert.equal(calls.length, 1, 'a 412 is never retried');
  assert.equal(new Headers(calls[0].init.headers).get('If-Match'), '"v1"');
});

test('a 412 after the retry policy resent the PUT is marked as retried', async () => {
  const { fetch, calls } = scripted([json(503, {}), json(412, {}, { ETag: '"v3"' })]);
  const err = await authenticatedFetch('/api/recipes/r1', { method: 'PUT', body: '{}' }, {}, deps(fetch)).catch((e) => e);
  assert.equal(calls.length, 2);
  assert.ok(isPreconditionFailed(err));
  assert.equal(err.retried, true);
});

test('sentFieldsMatch compares only the fields sent, in wire form, ignoring key order', () => {
  assert.equal(sentFieldsMatch({ rating: 3 }, RECIPE), true);
  assert.equal(sentFieldsMatch({ rating: 4 }, RECIPE), false);
  assert.equal(
    sentFieldsMatch({ ingredients: [{ item: 'water', unit: 'cup', amount: '1', id: 'i1' }], tags: ['quick'] }, RECIPE),
    true
  );
  // An undefined field is not on the wire, and the server keeps the stored value for a field it
  // is not sent (RecipeLink.TryNormalize: null keeps existing), so it is not compared.
  assert.equal(sentFieldsMatch({ rating: 3, imageUrl: undefined }, { ...RECIPE, imageUrl: 'https://x/y.jpg' }), true);
  // Nothing on the wire proves nothing.
  assert.equal(sentFieldsMatch({ imageUrl: undefined }, RECIPE), false);
  assert.equal(sentFieldsMatch({}, RECIPE), false);
});

test('sentFieldsMatch applies the server normalization (RecipeBuilder.cs) before comparing', () => {
  // The server gives an ingredient sent without an id its own id; only sent ids are compared.
  const stored = { ...RECIPE, ingredients: [{ id: 'server-made', amount: '2', unit: 'cup', item: 'flour' }] };
  assert.equal(sentFieldsMatch({ ingredients: [{ amount: ' 2 ', unit: 'cup', item: ' flour ' }, { item: '  ' }] }, stored), true);
  assert.equal(sentFieldsMatch({ ingredients: [{ id: 'mine', amount: '2', unit: 'cup', item: 'flour' }] }, stored), false);
  assert.equal(sentFieldsMatch({ ingredients: [{ amount: '3', unit: 'cup', item: 'flour' }] }, stored), false);
  // Text trimmed; numbers rounded half-up and clamped; tags cleaned; steps without blanks.
  assert.equal(sentFieldsMatch({ title: ' Soup ', servings: 2.4, rating: 9 }, { ...RECIPE, rating: 5 }), true);
  assert.equal(sentFieldsMatch({ tags: [' Quick ', 'quick', ''] , steps: [' Boil. ', ''] }, RECIPE), true);
  // A link is stored in absolute form; a blank one clears it.
  const linked = { ...RECIPE, imageUrl: 'https://example.com/' };
  assert.equal(sentFieldsMatch({ imageUrl: ' https://example.com ' }, linked), true);
  assert.equal(sentFieldsMatch({ imageUrl: '' }, RECIPE), true);
  assert.equal(sentFieldsMatch({ imageUrl: '' }, linked), false);
  // Unpredictable values never count as a match.
  assert.equal(sentFieldsMatch({ prepTime: Number.NaN }, RECIPE), false);
  assert.equal(sentFieldsMatch({ imageUrl: 'not a url' }, RECIPE), false);
});

test('a 412 on the resend after a 401 is still marked retried if an attempt before the 401 was resent', async () => {
  // Attempt 1 drops (it may have been saved), attempt 2 is refused 401, the resend with a fresh
  // token gets 412: possibly caused by our own attempt 1.
  const { fetch, calls } = scripted([new TypeError('connection reset'), json(401, {}), json(412, {}, { ETag: '"v4"' })]);
  const err = await authenticatedFetch('/api/recipes/r1', { method: 'PUT', body: '{}' }, {}, deps(fetch)).catch((e) => e);
  assert.equal(calls.length, 3);
  assert.ok(isPreconditionFailed(err));
  assert.equal(err.retried, true);
});

test('updateRecipe end to end: dropped attempt, retry gets 412, GET shows our edit, so it succeeds', async () => {
  const saved = { ...RECIPE, rating: 5, updatedAt: '2026-02-02T00:00:00Z' };
  const { fetch, calls } = scripted([
    new TypeError('connection reset'),
    json(412, { error: 'changed' }, { ETag: '"v2"' }),
    json(200, saved, { ETag: '"v2"' }),
  ]);
  const restore = replaceApiDependenciesForTests(deps(fetch));
  try {
    const result = await updateRecipe('r1', { rating: 5 }, RECIPE, 'cosmos', '"v1"');
    assert.deepEqual(result, { recipe: saved, etag: '"v2"' });
    assert.deepEqual(calls.map((c) => c.init.method), ['PUT', 'PUT', 'GET']);
    assert.equal(new Headers(calls[1].init.headers).get('If-Match'), '"v1"');
  } finally {
    restore();
  }
});

test('updateRecipe end to end: retried 412 where the stored recipe differs stays a conflict', async () => {
  const { fetch } = scripted([
    new TypeError('connection reset'),
    json(412, { error: 'changed' }, { ETag: '"v2"' }),
    json(200, { ...RECIPE, rating: 1 }, { ETag: '"v2"' }),
  ]);
  const restore = replaceApiDependenciesForTests(deps(fetch));
  try {
    const err = await updateRecipe('r1', { rating: 5 }, RECIPE, 'cosmos', '"v1"').catch((e) => e);
    assert.ok(isPreconditionFailed(err));
    assert.equal(err.etag, '"v2"');
  } finally {
    restore();
  }
});

test('deleteRecipe: a 404 on the first attempt means deleted elsewhere and is thrown as a 404', async () => {
  const { fetch, calls } = scripted([json(404, { error: 'Recipe not found.' })]);
  const restore = replaceApiDependenciesForTests(deps(fetch));
  try {
    const err = await deleteRecipe('r1', 'cosmos', '"v1"').then(() => 'resolved', (e) => e);
    assert.ok(err instanceof ApiError, `expected a 404 ApiError, got ${String(err)}`);
    assert.equal(err.status, 404);
    assert.equal(err.retried, false);
    assert.equal(calls.length, 1);
  } finally {
    restore();
  }
});

test('deleteRecipe: a 404 on a resend is our own earlier attempt, so it succeeds', async () => {
  const { fetch, calls } = scripted([new TypeError('connection reset'), json(404, { error: 'Recipe not found.' })]);
  const restore = replaceApiDependenciesForTests(deps(fetch));
  try {
    assert.equal(await deleteRecipe('r1', 'cosmos', '"v1"'), undefined);
    assert.deepEqual(calls.map((c) => c.init.method), ['DELETE', 'DELETE']);
  } finally {
    restore();
  }
});

test('deleteRecipe: a 404 on a resend after a 502, 503 or 504 is our own earlier attempt, so it succeeds', async () => {
  for (const status of [502, 503, 504]) {
    const { fetch, calls } = scripted([json(status, {}), json(404, { error: 'Recipe not found.' })]);
    const restore = replaceApiDependenciesForTests(deps(fetch));
    try {
      assert.equal(await deleteRecipe('r1', 'cosmos', '"v1"'), undefined, `after a ${status}`);
      assert.equal(calls.length, 2);
    } finally {
      restore();
    }
  }
});

test('deleteRecipe: a 404 on a resend after only 429s means deleted elsewhere: the rate limiter answered before the endpoint', async () => {
  const { fetch, calls } = scripted([json(429, {}), json(429, {}), json(404, { error: 'Recipe not found.' })]);
  const restore = replaceApiDependenciesForTests(deps(fetch));
  try {
    const err = await deleteRecipe('r1', 'cosmos', '"v1"').then(() => 'resolved', (e) => e);
    assert.ok(err instanceof ApiError, `expected a 404 ApiError, got ${String(err)}`);
    assert.equal(err.status, 404);
    assert.equal(err.retried, true, 'it was resent');
    assert.equal(err.earlierAttemptMayHaveApplied, false);
    assert.equal(calls.length, 3);
  } finally {
    restore();
  }
});

test('deleteRecipe: a 404 after a 429 and a dropped connection is still ours: one attempt may have landed', async () => {
  const { fetch } = scripted([json(429, {}), new TypeError('connection reset'), json(404, { error: 'Recipe not found.' })]);
  const restore = replaceApiDependenciesForTests(deps(fetch));
  try {
    assert.equal(await deleteRecipe('r1', 'cosmos', '"v1"'), undefined);
  } finally {
    restore();
  }
});

test('earlierAttemptMayHaveApplied carries across the resend after a 401', async () => {
  // 503 (may have landed), then 401: the token is refreshed and the request sent once more.
  const { fetch } = scripted([json(503, {}), json(401, {}), json(404, { error: 'Recipe not found.' })]);
  const err = await authenticatedFetch('https://api/r1', { method: 'DELETE' }, {}, deps(fetch)).then(
    () => 'resolved',
    (e) => e
  );
  assert.equal(err.status, 404);
  assert.equal(err.earlierAttemptMayHaveApplied, true);
});

test('retried 412 whose stored recipe holds what we sent is our own save: success', async () => {
  const err = new ApiError('changed', 412, { etag: '"v3"', retried: true });
  let fetched = 0;
  const current = { recipe: { ...RECIPE, rating: 5 }, etag: '"v3"' };
  const result = await resolveRetriedConflict(err, { rating: 5 }, async () => {
    fetched += 1;
    return current;
  });
  assert.equal(result, current);
  assert.equal(fetched, 1);
});

test('retried 412 whose stored recipe differs is a real conflict', async () => {
  const err = new ApiError('changed', 412, { etag: '"v3"', retried: true });
  const result = await resolveRetriedConflict(err, { rating: 5 }, async () => ({ recipe: { ...RECIPE, rating: 2 }, etag: '"v3"' }));
  assert.equal(result, null);
});

test('a 412 on the first attempt, or any other error, is never second-guessed', async () => {
  let fetched = 0;
  const fetchCurrent = async () => {
    fetched += 1;
    return { recipe: RECIPE, etag: '"v1"' };
  };
  assert.equal(await resolveRetriedConflict(new ApiError('changed', 412, { retried: false }), { rating: 3 }, fetchCurrent), null);
  assert.equal(await resolveRetriedConflict(new ApiError('boom', 500, { retried: true }), { rating: 3 }, fetchCurrent), null);
  assert.equal(fetched, 0);
});
