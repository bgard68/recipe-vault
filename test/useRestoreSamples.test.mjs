// useRestoreSamples in a DOM, without the dialog: the hook itself allows one restore at a time,
// whoever calls it, and frees the guard once the request has settled, failed or not.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useRestoreSamples } from '../src/hooks/useRestoreSamples.ts';
import { hasUnansweredWrite } from '../src/utils/writesInFlight.ts';

let restoreApi = () => undefined;

afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
});

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const NOTHING_RESTORED = { restoredCount: 0, recipes: [], etags: {} };

/**
 * Routes the API's fetch through `respond` and records each request. `respond` returns the
 * Response, or a promise of one the test settles itself.
 */
function fakeServer(respond) {
  const requests = [];
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: (url, init) => {
        requests.push({ url, init });
        return respond(url, init);
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  });
  return requests;
}

function renderRestore(captureSession = () => () => true) {
  const notes = [];
  const { result } = renderHook(() => {
    const [, setRecipes] = useState([]);
    const [, setSelectedRecipe] = useState(null);
    const [versions] = useState(() => new RecipeVersions());
    return useRestoreSamples({
      storageMode: 'cosmos',
      captureSession,
      notify: (message) => notes.push(message),
      setRecipes,
      setSelectedRecipe,
      versions,
    });
  });
  return { result, notes };
}

test('a second call while a restore is in flight sends nothing, even in the same tick', async () => {
  let answer;
  const pending = new Promise((resolve) => {
    answer = resolve;
  });
  const requests = fakeServer(() => pending);
  const { result, notes } = renderRestore();

  // Both calls start before React re-renders, so restoringSamples is still false for the second:
  // only the hook's own guard can stop it.
  let first;
  let second;
  await act(async () => {
    first = result.current.handleRestoreSamples('missing');
    second = result.current.handleRestoreSamples('reset');
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(requests.length, 1, 'the second call must not send a second request');
  assert.equal(JSON.parse(requests[0].init.body).mode, 'missing');
  assert.equal(result.current.restoringSamples, true);

  await act(async () => {
    answer(jsonResponse(NOTHING_RESTORED));
    await Promise.all([first, second]);
  });
  assert.equal(result.current.restoringSamples, false);
  assert.deepEqual(notes, ['All sample recipes are already there']);
});

test("an unanswered restore counts as its user's write after the session has ended, until it is answered", async () => {
  let answer;
  fakeServer(() => new Promise((resolve) => (answer = resolve)));
  try {
    setCurrentSession({ userId: 'alice', provider: 'entra-external-id', storage: 'cosmos' });
    const { result } = renderRestore();
    let done;
    await act(async () => {
      done = result.current.handleRestoreSamples('missing');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    setCurrentSession(null);
    assert.equal(hasUnansweredWrite('alice'), true);
    assert.equal(hasUnansweredWrite('bob'), false);

    await act(async () => {
      answer(jsonResponse(NOTHING_RESTORED));
      await done;
    });
    assert.equal(hasUnansweredWrite('alice'), false);
  } finally {
    setCurrentSession(null);
  }
});

test('once a restore has finished, the next one is sent', async () => {
  const requests = fakeServer(() => Promise.resolve(jsonResponse(NOTHING_RESTORED)));
  const { result } = renderRestore();
  await act(() => result.current.handleRestoreSamples('missing'));
  await act(() => result.current.handleRestoreSamples('reset'));
  assert.deepEqual(
    requests.map((r) => JSON.parse(r.init.body).mode),
    ['missing', 'reset']
  );
});

test('a failed restore frees the guard, so the user can retry from the dialog', async (t) => {
  // useRestoreSamples logs the failure with console.error; keep it out of the test output.
  t.mock.method(console, 'error', () => undefined);
  let fail = true;
  const requests = fakeServer(() =>
    Promise.resolve(fail ? jsonResponse({ error: 'Bad request' }, 400) : jsonResponse(NOTHING_RESTORED))
  );
  const { result } = renderRestore();
  await act(() => result.current.handleRestoreSamples('missing'));
  assert.notEqual(result.current.restoreError, null);
  assert.equal(result.current.restoringSamples, false);

  fail = false;
  await act(() => result.current.handleRestoreSamples('missing'));
  assert.equal(requests.length, 2);
  assert.equal(result.current.restoreError, null);
});

test('if capturing the session throws, the guard is still freed and the next restore is sent', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const requests = fakeServer(() => Promise.resolve(jsonResponse(NOTHING_RESTORED)));
  let throwOnce = true;
  const { result, notes } = renderRestore(() => {
    if (throwOnce) {
      throwOnce = false;
      throw new Error('session lookup failed');
    }
    return () => true;
  });

  await act(() => result.current.handleRestoreSamples('missing'));
  assert.equal(requests.length, 0, 'nothing is sent when the session could not be captured');
  assert.notEqual(result.current.restoreError, null, 'the failure is shown in the dialog');
  assert.equal(result.current.restoringSamples, false);

  await act(() => result.current.handleRestoreSamples('missing'));
  assert.equal(requests.length, 1, 'a stuck guard would send nothing here');
  assert.deepEqual(notes, ['All sample recipes are already there']);
});
