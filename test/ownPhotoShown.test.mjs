// The user's own picture on a card and in the recipe window: which picture wins, that a long list does
// not load them all, and that every blob: address is given back.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { forgetKeptPhotos } from '../src/api/photoStore.ts';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { RecipeDetailIntro } from '../src/components/RecipeDetailIntro.tsx';
import { ShareRecipeDialog } from '../src/components/ShareRecipeDialog.tsx';
import { createLimiter } from '../src/utils/limiter.ts';
import { jpegOf } from './support/photos.mjs';

// The photos are only named here, never fetched.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const PHOTO = 'aaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbb';
const LINK = 'https://photos.example.test/a.jpg';
const noop = () => undefined;

const realObserver = globalThis.IntersectionObserver;
const { createObjectURL, revokeObjectURL } = URL;
const realError = console.error;
/** The observers that are watching, to say what comes near the screen. */
let watching;
let requests;
let openUrls;
let undo;

beforeEach(() => {
  console.error = noop; // Failures are logged by design.
  watching = [];
  globalThis.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(element) {
      this.element = element;
      watching.push(this);
    }
    disconnect() {
      watching = watching.filter((o) => o !== this);
    }
  };
  openUrls = new Set();
  let made = 0;
  URL.createObjectURL = () => {
    made += 1;
    openUrls.add(`blob:http://localhost/${made}`);
    return `blob:http://localhost/${made}`;
  };
  URL.revokeObjectURL = (url) => openUrls.delete(url);
  requests = [];
  undo = replacePhotoDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: (url, init) =>
        new Promise((resolve, reject) => {
          const id = url.split('/').at(-2);
          const respond = (status, body, headers) => act(async () => resolve(new Response(body, { status, headers })));
          init.signal?.addEventListener('abort', () => reject(init.signal.reason));
          requests.push({
            id,
            give: (photo = PHOTO) => respond(200, jpegOf(), { 'Content-Type': 'image/jpeg', ETag: `"${photo}"` }),
            refuse: () => respond(404, '{"error":"Not found"}', { 'Content-Type': 'application/json' }),
          });
        }),
      sleep: async () => undefined,
      random: () => 0,
    },
  });
  setCurrentSession({ userId: 'u1', provider: 'entra-external-id', storage: 'cosmos' });
});
afterEach(async () => {
  cleanup();
  undo();
  setCurrentSession(null);
  await forgetKeptPhotos();
  globalThis.IntersectionObserver = realObserver;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  console.error = realError;
});

const recipe = (overrides = {}) => ({
  id: 'r1',
  userId: 'u1',
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});
const card = (overrides) => h(RecipeCard, { key: overrides?.id, recipe: recipe(overrides), onOpen: noop, onToggleFavorite: noop });
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));
const comeNear = async (...observers) => {
  await act(async () => observers.forEach((o) => o.callback([{ isIntersecting: true }])));
  await settle();
};
const address = () => document.querySelector('img')?.getAttribute('src') ?? null;

test('a card loads its picture when it comes near the screen, and shows it before the link', async () => {
  render(card({ photo: PHOTO, imageUrl: LINK }));
  await settle();
  assert.deepEqual(requests, [], 'it was loaded far from the screen');
  assert.equal(address(), null, 'the other site was asked for a photo nobody gets to see');
  await comeNear(...watching);
  await requests[0].give();
  assert.match(address(), /^blob:/);
});

test('the recipe window shows it at once', async () => {
  render(h(RecipeDetailIntro, { recipe: recipe({ photo: PHOTO, imageUrl: LINK }), servings: 2, setServings: noop, onRate: noop }));
  await settle();
  await requests[0].give();
  assert.match(address(), /^blob:/);
});

const intro = (overrides) =>
  h(RecipeDetailIntro, { recipe: recipe({ imageUrl: LINK, ...overrides }), servings: 2, setServings: noop, onRate: noop });
const cannotBeShown = () => screen.queryByText("Your photo can't be shown right now.");

test('the recipe window says when the own picture cannot be shown and another one stands in for it', async () => {
  render(intro({ photo: PHOTO }));
  await settle();
  assert.equal(cannotBeShown(), null, 'it is still loading');
  await requests[0].refuse();
  assert.ok(cannotBeShown());
  assert.equal(address(), LINK);
});

test('the recipe window says nothing about a picture that is shown, or that there is none', async () => {
  const { unmount } = render(intro({ photo: PHOTO }));
  await settle();
  await requests[0].give();
  assert.equal(cannotBeShown(), null);
  unmount();
  render(intro({}));
  assert.equal(cannotBeShown(), null);
});

test('a recipe without a picture of its own shows its link at once and asks for nothing', async () => {
  render(card({ imageUrl: LINK }));
  await comeNear(...watching);
  assert.equal(address(), LINK);
  assert.deepEqual(requests, []);
});

test('a picture that is gone, or that the browser cannot show, gives way to the link', async () => {
  const { unmount } = render(card({ photo: PHOTO, imageUrl: LINK }));
  await comeNear(...watching);
  await requests[0].refuse();
  assert.equal(address(), LINK);
  unmount();
  render(card({ id: 'r2', photo: OTHER, imageUrl: LINK }));
  await comeNear(...watching);
  await requests[1].give(OTHER);
  await act(async () => fireEvent.error(document.querySelector('img')));
  assert.equal(address(), LINK);
});

test('three pictures load at a time, and a card that goes away gives up its place in the line', async () => {
  const list = (...ids) => h('div', null, ids.map((id) => card({ id, photo: PHOTO })));
  const { rerender } = render(list('a', 'b', 'c', 'd', 'e'));
  await comeNear(...watching);
  assert.deepEqual(requests.map((r) => r.id), ['a', 'b', 'c']);
  rerender(list('a', 'b', 'c', 'e'));
  await requests[0].refuse();
  await settle();
  assert.deepEqual(requests.map((r) => r.id), ['a', 'b', 'c', 'e']);
});

test('every address is given back: when the picture changes, and when the card goes away', async () => {
  const { rerender, unmount } = render(card({ photo: PHOTO }));
  await comeNear(...watching);
  await requests[0].give();
  const first = address();
  rerender(card({ photo: OTHER }));
  assert.equal(address(), null, 'the old picture stands for the new one');
  assert.ok(!openUrls.has(first));
  await settle();
  await requests[1].give(OTHER);
  assert.equal(openUrls.size, 1);
  unmount();
  assert.equal(openUrls.size, 0);
});

test('a picture that comes after its card went away gets no address', async () => {
  const { unmount } = render(card({ photo: PHOTO }));
  await comeNear(...watching);
  unmount();
  await requests[0].give();
  await settle();
  assert.equal(openUrls.size, 0);
});

test('the share dialog says that the picture is not shared, for a recipe that has one', () => {
  const { unmount } = render(h(ShareRecipeDialog, { recipe: recipe({ photo: PHOTO }), onClose: noop }));
  assert.ok(screen.getByText("Your photo isn't shared."));
  unmount();
  render(h(ShareRecipeDialog, { recipe: recipe({ imageUrl: LINK }), onClose: noop }));
  assert.equal(screen.queryByText("Your photo isn't shared."), null);
});

test('the limiter gives a place back after a failure, and skips a task that was given up', async () => {
  const limit = createLimiter(1);
  const ran = [];
  let end;
  const first = limit(() => new Promise((_, reject) => (end = () => reject(new Error('failed')))));
  const controller = new AbortController();
  const second = limit(async () => ran.push('second'), controller.signal);
  const third = limit(async () => ran.push('third'));
  controller.abort(new Error('given up'));
  await assert.rejects(second, /given up/);
  const failed = assert.rejects(first, /failed/);
  end();
  await failed;
  await third;
  assert.deepEqual(ran, ['third']);
});
