// The screen stays on while a recipe is open: when the lock is asked for, given back and asked for
// again, against a fake of the browser's Screen Wake Lock API.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';
import { keepScreenOn, SCREEN_ON_MS } from '../src/utils/screenWakeLock.ts';

const nothing = () => {};
const RECIPE = {
  id: 'r1', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy', prepTime: 5, cookTime: 10,
  servings: 2, rating: 0, favorite: false, tags: [], ingredients: [], steps: ['Chop'], notes: '', imageUrl: '', sourceUrl: '',
};
const recipeWindow = () =>
  h(RecipeDetailModal, {
    recipe: RECIPE, onClose: nothing, onEdit: nothing, onDuplicate: nothing, onDelete: async () => {}, onToggleFavorite: nothing, onRate: nothing,
  });

/** Every lock the browser gave, and how often it was asked. */
let locks;
let asked;
let answer;
let visibility;
let stop;
const held = () => locks.filter((lock) => !lock.released).length;
const settle = () => new Promise((resolve) => setImmediate(resolve));

function grant() {
  const lock = new EventTarget();
  lock.released = false;
  lock.release = async () => {
    if (lock.released) return;
    lock.released = true;
    lock.dispatchEvent(new Event('release'));
  };
  locks.push(lock);
  return lock;
}
const refuse = () => {
  throw new DOMException('Battery is low', 'NotAllowedError');
};

async function setVisibility(state) {
  visibility = state;
  // As the browser does: hiding the page takes every lock back.
  if (state === 'hidden') for (const lock of locks) await lock.release();
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  locks = [];
  asked = 0;
  answer = grant;
  visibility = 'visible';
  stop = nothing;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async (type) => {
        assert.equal(type, 'screen');
        asked += 1;
        return answer();
      },
    },
  });
});
afterEach(() => {
  stop();
  cleanup();
  delete navigator.wakeLock;
  delete document.visibilityState;
  mock.timers.reset();
});

test('the screen is kept on while the recipe window is open, and no longer', async () => {
  const { unmount } = render(recipeWindow());
  await settle();
  assert.equal(held(), 1);
  unmount();
  await settle();
  assert.deepEqual([held(), asked], [0, 1]);
});

test('a page that was hidden gets it back when it is shown, unless the recipe was closed', async () => {
  const { unmount } = render(recipeWindow());
  await settle();
  await setVisibility('hidden');
  assert.deepEqual([held(), asked], [0, 1]);
  await setVisibility('visible');
  assert.deepEqual([held(), asked], [1, 2]);
  unmount();
  await setVisibility('hidden');
  await setVisibility('visible');
  assert.deepEqual([held(), asked], [0, 2]);
});

test('a phone left lying open goes dark again; a touch, key or scroll starts the time afresh', async () => {
  render(recipeWindow());
  await settle();
  for (const touch of [
    () => fireEvent.pointerUp(document.body),
    () => fireEvent.keyDown(document.body, { key: 'ArrowDown' }),
    // Not bubbling, as in a browser.
    () => document.querySelector('.detail-scroll').dispatchEvent(new Event('scroll')),
  ]) {
    mock.timers.tick(SCREEN_ON_MS - 1);
    touch();
    mock.timers.tick(SCREEN_ON_MS - 1);
    await settle();
    assert.equal(held(), 1);
    mock.timers.tick(1);
    await settle();
    assert.equal(held(), 0);
    touch();
    await settle();
    assert.equal(held(), 1);
  }
});

test('a refusal is quiet, and only a tap or key asks again, not every scroll', async () => {
  const error = mock.method(console, 'error', nothing);
  answer = refuse;
  stop = keepScreenOn();
  await settle();
  for (let i = 0; i < 5; i += 1) {
    document.dispatchEvent(new Event('scroll'));
    await settle();
  }
  assert.equal(asked, 1);
  answer = grant;
  fireEvent.pointerUp(document.body);
  await settle();
  assert.deepEqual([asked, held(), error.mock.callCount()], [2, 1, 0]);
  error.mock.restore();
});

test('a lock that arrives after the recipe was closed is given back at once', async () => {
  let arrive;
  answer = () => new Promise((resolve) => (arrive = () => resolve(grant())));
  keepScreenOn()();
  arrive();
  await settle();
  assert.deepEqual([locks.length, held()], [1, 0]);
});

test('a browser without the API shows the recipe as before', () => {
  delete navigator.wakeLock;
  assert.equal('wakeLock' in navigator, false);
  render(recipeWindow()).unmount();
});
