// "Delete my data" when the first attempt gets no answer within its 90 seconds: it is sent again, and the
// count of the second attempt, which is only what was left, is not reported as the whole.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { deleteAllMyData, replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';

let undoSeam = () => undefined;
afterEach(() => {
  undoSeam();
  undoSeam = () => undefined;
});

test('an attempt that gets no answer in 90 seconds is sent again, and its count is unknown', async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const controller = new AbortController();
    limits.push({ ms, controller });
    return controller.signal;
  });
  const sent = [];
  const fetch = (url, { method, signal }) => {
    sent.push(`${method} ${url.slice(url.indexOf('/api/'))}`);
    if (sent.length > 1) {
      return Promise.resolve(Response.json({ deletedCount: 3, deletedParts: ['recipes'] }));
    }
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      // The time is up as soon as the request waits for its answer.
      setImmediate(() => limits[0].controller.abort(new DOMException('The time is up', 'TimeoutError')));
    });
  };
  undoSeam = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch, sleep: async () => undefined, random: () => 0 },
  });

  const result = await deleteAllMyData('cosmos', ['recipes']);

  assert.deepEqual(result, { deletedCount: null });
  assert.deepEqual(sent, Array(2).fill('DELETE /api/me/data?parts=recipes'));
  assert.deepEqual(limits.map(({ ms }) => ms), [90_000, 90_000]);
});
