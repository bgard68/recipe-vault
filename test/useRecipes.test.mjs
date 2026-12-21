// useRecipes in a DOM: only the newest load may update the list, and it sets the versions.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { loadRecipes, replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useRecipes } from '../src/hooks/useRecipes.ts';

afterEach(cleanup);

const SESSION = {
  userId: 'u1',
  email: 'a@example.com',
  displayName: 'A',
  provider: 'entra',
  storage: 'cosmos',
  tokenExpiresAt: null,
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const listOf = (title, etag) => ({
  storage: 'cosmos',
  recipes: [{ id: 'r1', title }],
  etags: new Map([['r1', etag]]),
});

// Stable callbacks: useRecipes lists them as effect dependencies.
const noop = () => undefined;
const always = () => () => true;

test('an older load that finishes after a newer one is dropped', async () => {
  const loads = [];
  const load = () => {
    const d = deferred();
    loads.push(d);
    return d.promise;
  };
  const { result } = renderHook(() =>
    useRecipes({
      authReady: true,
      session: SESSION,
      setStorageMode: noop,
      setAlertMessage: noop,
      changeSession: noop,
      captureSession: always,
      load,
    })
  );
  assert.equal(loads.length, 1, 'the session triggers the first load');

  // A retry starts a second load while the first is still running.
  act(() => {
    void result.current.fetchUserRecipes('cosmos');
  });
  assert.equal(loads.length, 2);

  await act(async () => loads[1].resolve(listOf('newer', '"n"')));
  await act(async () => loads[0].resolve(listOf('older', '"o"')));

  assert.equal(result.current.recipes[0].title, 'newer');
  assert.equal(result.current.versions.get('r1'), '"n"');
  assert.equal(result.current.loading, false);
});

/**
 * A server that answers every list request 503, so the real load path keeps retrying, and a
 * retry wait that lasts until the load is aborted. Records each request and each abort.
 */
function unavailableServer() {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, signal: init.signal });
    return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
  };
  // Never resolves on its own: only an abort ends the wait, with the abort reason.
  const sleep = (_ms, signal) =>
    new Promise((_resolve, reject) => {
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  return { calls, deps: { getToken: async () => 'token', retry: { fetch, sleep, random: () => 0 } } };
}

test('signing out aborts the load: it stops retrying and sets no state', async () => {
  const server = unavailableServer();
  const restore = replaceApiDependenciesForTests(server.deps);
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const { result, rerender } = renderHook((props) => useRecipes({ ...props, load: loadRecipes }), {
      initialProps: {
        authReady: true,
        session: SESSION,
        setStorageMode: noop,
        setAlertMessage: noop,
        changeSession: noop,
        captureSession: always,
      },
    });
    await act(async () => undefined);
    assert.equal(server.calls.length, 1, 'the first attempt was sent and is waiting to retry');

    rerender({
      authReady: true,
      session: null,
      setStorageMode: noop,
      setAlertMessage: noop,
      changeSession: noop,
      captureSession: always,
    });
    await act(async () => undefined);

    assert.equal(server.calls.length, 1, 'no further attempt after the abort');
    assert.equal(server.calls[0].signal.aborted, true, 'the request itself saw the abort');
    assert.equal(result.current.loadError, null, 'an abort is not a load error');
    assert.deepEqual(result.current.recipes, []);
    assert.equal(result.current.loading, false);
    assert.deepEqual(errors, [], 'an abort is not reported as an error');
  } finally {
    console.error = originalError;
    restore();
  }
});

test('unmounting aborts the load in flight', async () => {
  const server = unavailableServer();
  const restore = replaceApiDependenciesForTests(server.deps);
  try {
    const { unmount } = renderHook(() =>
      useRecipes({
        authReady: true,
        session: SESSION,
        setStorageMode: noop,
        setAlertMessage: noop,
        changeSession: noop,
        captureSession: always,
        load: loadRecipes,
      })
    );
    await act(async () => undefined);
    unmount();
    await act(async () => undefined);
    assert.equal(server.calls.length, 1);
    assert.equal(server.calls[0].signal.aborted, true);
  } finally {
    restore();
  }
});

test('a newer load aborts the older one; the older one sets nothing', async () => {
  const signals = [];
  const loads = [];
  const load = (_mode, signal) => {
    signals.push(signal);
    const d = deferred();
    loads.push(d);
    // As fetchWithRetry does: an abort rejects with the signal's reason.
    signal.addEventListener('abort', () => d.reject(signal.reason), { once: true });
    return d.promise;
  };
  const { result } = renderHook(() =>
    useRecipes({
      authReady: true,
      session: SESSION,
      setStorageMode: noop,
      setAlertMessage: noop,
      changeSession: noop,
      captureSession: always,
      load,
    })
  );
  await act(async () => {
    void result.current.fetchUserRecipes('cosmos');
  });
  assert.equal(signals[0].aborted, true, 'the first load was aborted by the second');
  assert.equal(signals[1].aborted, false);
  assert.equal(result.current.loadError, null);
  assert.equal(result.current.loading, true, 'still loading: the newer load is running');

  await act(async () => loads[1].resolve(listOf('newer', '"n"')));
  assert.equal(result.current.recipes[0].title, 'newer');
  assert.equal(result.current.loading, false);
});

test('a load replaces the version map; clearing the list forgets every version', async () => {
  const load = async () => listOf('x', '"v1"');
  const { result } = renderHook(() =>
    useRecipes({
      authReady: true,
      session: SESSION,
      setStorageMode: noop,
      setAlertMessage: noop,
      changeSession: noop,
      captureSession: always,
      load,
    })
  );
  await act(async () => undefined);
  result.current.versions.set('stale', '"s"');
  await act(() => result.current.fetchUserRecipes('cosmos'));
  assert.equal(result.current.versions.get('stale'), undefined);
  assert.equal(result.current.versions.get('r1'), '"v1"');
  act(() => result.current.clearRecipes());
  assert.equal(result.current.versions.size, 0);
});
