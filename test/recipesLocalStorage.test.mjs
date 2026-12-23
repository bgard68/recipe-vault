// The demo and the local preview when this browser's storage is full or blocked: the user reads
// what to do, not the browser's own "Failed to execute 'setItem' on 'Storage'...".
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import * as api from '../src/api/recipesApi.ts';

const FULL =
  "This browser's storage for this site is full, so nothing was saved. Delete recipes you no longer need, then try again.";
const BLOCKED =
  "This browser doesn't let this site store data, so nothing was saved. Allow it in the browser's settings, then try again.";

const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const useStorage = (descriptor) => Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor });
const raw = (name) => new DOMException("Failed to execute 'setItem' on 'Storage'", name);
const failing = (err) => ({
  value: {
    getItem: () => null,
    setItem: () => {
      throw err;
    },
  },
});

beforeEach(() => setCurrentSession({ userId: 'tab-user', provider: 'local-preview', storage: 'browser-local' }));
afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', realStorage);
  setCurrentSession(null);
});

const key = () => 'key';
const writes = {
  create: () => api.createRecipe({ title: 'Soup' }, 'browser-local', key),
  import: () => api.importRecipes([{ title: 'Soup' }], 'browser-local', key),
  'delete all': () => api.deleteAllMyData('browser-local', ['recipes']),
};

for (const [name, write] of Object.entries(writes)) {
  test(`${name}: full storage and blocked storage each say what to do, and keep the cause`, async () => {
    const full = raw('QuotaExceededError');
    useStorage(failing(full));
    await assert.rejects(write(), (err) => err.message === FULL && err.cause === full);

    // Some browsers refuse the property itself.
    const blocked = raw('SecurityError');
    useStorage({
      get: () => {
        throw blocked;
      },
    });
    await assert.rejects(write(), (err) => err.message === BLOCKED && err.cause === blocked);
  });
}

test('any other failure is a bug and is passed on as it is', async () => {
  const bug = new RangeError('bug');
  // The first read stores the samples, so there must be a list already.
  useStorage({ value: { ...failing(bug).value, getItem: () => '[]' } });
  await assert.rejects(writes.create(), (err) => err === bug);
});
