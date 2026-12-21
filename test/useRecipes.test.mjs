// useRecipes in a DOM: only the newest load may update the list, and it sets the versions.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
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
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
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
