// A signed-in user's own pictures over a fake fetch: what is sent, what is kept on this device and for
// whom, and that a picture that is gone, and signing out, leave none of it behind.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { initializeAuth, signInWithEntra, signOut } from '../src/api/authApi.ts';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { deletePhoto, getPhoto, putPhoto, replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';
import { keptPhoto } from '../src/api/photoStore.ts';
import {
  deleteRecipe,
  loadRecipes,
  replaceApiDependenciesForTests,
  restoreSampleRecipes,
} from '../src/api/recipesApi.ts';
import { sanitizeRecipe } from '../src/api/recipeSanitize.ts';
import { photoIdOf } from '../src/utils/photoFormat.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';
import { bytesOf, installFakeCaches, jpegOf } from './support/photos.mjs';

const ALICE = account('alice');
const BOB = account('bob');
const KEPT = 'recipe-vault.photos.v1';
const PHOTO = 'aaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbb';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const picture = (blob, photo) =>
  new Response(blob, { status: 200, headers: { 'Content-Type': 'image/jpeg', ETag: `"${photo}"` } });

const realFetch = globalThis.fetch;
let sent;
let answer;
let slept;
let msal;
let fake;
let undo;

beforeEach(async () => {
  globalThis.fetch = async () => json({ storage: 'cosmos' });
  fake = installFakeCaches();
  sent = [];
  slept = [];
  answer = () => {
    throw new Error('The test did not script an answer');
  };
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: () => undefined,
  });
  const undoMsal = replaceMsalClientForTests(msal.create);
  const undoApi = replacePhotoDependenciesForTests({
    getToken: getApiBearerToken,
    retry: {
      fetch: async (url, init) => {
        sent.push({ url, method: init.method, type: new Headers(init.headers).get('Content-Type'), body: init.body });
        return await answer(sent.length);
      },
      sleep: async (ms) => void slept.push(ms),
      random: () => 0,
    },
  });
  undo = () => {
    undoApi();
    undoMsal();
  };
  await signInAs(ALICE);
});
afterEach(async () => {
  await signOut();
  undo();
  fake.remove();
  globalThis.fetch = realFetch;
  sessionStorage.clear();
});

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  await signInWithEntra();
}

test('a picture is sent as it is, and the recipe comes back with its version', async () => {
  const jpeg = jpegOf();
  answer = () => json({ id: 'r/1', photo: PHOTO }, 200, { ETag: '"v2"' });
  const saved = await putPhoto('r/1', jpeg);
  assert.deepEqual(saved, { recipe: { id: 'r/1', photo: PHOTO }, etag: '"v2"' });
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/api\/recipes\/r%2F1\/photo$/);
  assert.deepEqual([sent[0].method, sent[0].type], ['PUT', 'image/jpeg']);
  assert.equal(sent[0].body, jpeg);
});

test('a picture this device sent is shown from this device', async () => {
  const photo = await photoIdOf(jpegOf(7));
  answer = () => json({ id: 'r1', photo });
  await putPhoto('r1', jpegOf(7));
  const shown = await getPhoto({ id: 'r1', photo });
  assert.deepEqual(await bytesOf(shown), await bytesOf(jpegOf(7)));
  assert.equal(sent.length, 1, 'it was downloaded');
});

test('a picture the API took something out of is kept only as the API has it', async () => {
  const [withPlace, clean] = [jpegOf(7), jpegOf(8)];
  const photo = await photoIdOf(clean);
  answer = (n) => (n === 1 ? json({ id: 'r1', photo }) : picture(clean, photo));
  await putPhoto('r1', withPlace);
  assert.deepEqual(fake.stored(KEPT), [], 'the next backup would have what the API took out');
  assert.deepEqual(await bytesOf(await getPhoto({ id: 'r1', photo })), await bytesOf(clean));
});

test('a picture is downloaded once, and again when the recipe has another one', async () => {
  answer = (n) => picture(jpegOf(n), n === 1 ? PHOTO : OTHER);
  await getPhoto({ id: 'r1', photo: PHOTO });
  await getPhoto({ id: 'r1', photo: PHOTO });
  assert.equal(sent.length, 1);
  const changed = await getPhoto({ id: 'r1', photo: OTHER });
  assert.equal(sent.length, 2);
  assert.deepEqual(await bytesOf(changed), await bytesOf(jpegOf(2)));
});

test('a picture that was replaced meanwhile is kept as what it is, not as what was asked for', async () => {
  answer = () => picture(jpegOf(), OTHER);
  await getPhoto({ id: 'r1', photo: PHOTO });
  assert.equal(fake.stored(KEPT).length, 1);
  assert.match(fake.stored(KEPT)[0], new RegExp(`/${OTHER}$`));
});

for (const [name, blob] of [
  ['markup', new Blob(['<svg onload="alert(1)"/>'], { type: 'image/jpeg' })],
  ['more than a picture may have', jpegOf(1, 100_001)],
]) {
  test(`an answer that is ${name} is neither shown nor kept`, async () => {
    answer = () => picture(blob, PHOTO);
    await assert.rejects(getPhoto({ id: 'r1', photo: PHOTO }), /cannot be used/);
    assert.deepEqual(fake.stored(KEPT), []);
  });
}

test('what the API would refuse is not sent', async () => {
  await assert.rejects(putPhoto('r1', jpegOf(1, 100_001)), { status: 413 });
  await assert.rejects(putPhoto('r1', new Blob(['<svg/>'], { type: 'image/jpeg' })), { status: 415 });
  assert.deepEqual(sent, []);
});

test('an answer without a valid photo is not reported as saved', async () => {
  answer = () => json({ id: 'r1', photo: '../../evil' });
  await assert.rejects(putPhoto('r1', jpegOf()), /did not confirm/);
});

test('uploads go one at a time, and a 429 is waited out for up to a minute', async () => {
  let running = 0;
  let most = 0;
  answer = async (n) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setImmediate(resolve));
    running -= 1;
    return n === 1 ? json({ error: 'Too many' }, 429, { 'Retry-After': '45' }) : json({ id: 'r', photo: PHOTO });
  };
  await Promise.all(['r1', 'r2', 'r3'].map((id) => putPhoto(id, jpegOf())));
  assert.equal(most, 1);
  assert.equal(sent.length, 4);
  assert.equal(slept.length, 1);
  assert.ok(slept[0] >= 45_000, `waited ${slept[0]} ms`);
});

test('the longest wait of an upload is the whole minute of the rate limit, and not more', async () => {
  answer = (n) =>
    n === 1 ? json({ error: 'Too many' }, 429, { 'Retry-After': '60' }) : json({ id: 'r1', photo: PHOTO });
  await putPhoto('r1', jpegOf());
  assert.deepEqual(sent.map((r) => r.method), ['PUT', 'PUT']);
  assert.equal(slept.length, 1);
  assert.ok(slept[0] >= 60_000, `waited ${slept[0]} ms`);
  answer = () => json({ error: 'Too many' }, 429, { 'Retry-After': '61' });
  await assert.rejects(putPhoto('r1', jpegOf()), { status: 429 });
  assert.equal(slept.length, 1);
  assert.equal(sent.length, 3);
});

test('removing it gives the recipe without it, with its version', async () => {
  answer = () => json({ id: 'r1' }, 200, { ETag: '"v3"' });
  assert.deepEqual(await deletePhoto('r1'), { recipe: { id: 'r1' }, etag: '"v3"' });
  assert.equal(sent[0].method, 'DELETE');
});

/** Answers the recipe requests, not the picture ones, while `use` runs. */
async function withRecipeService(body, use) {
  const restore = replaceApiDependenciesForTests({
    getToken: getApiBearerToken,
    retry: { fetch: async () => json(body), sleep: async () => undefined, random: () => 0 },
  });
  try {
    await use();
  } finally {
    restore();
  }
}

const GONE = [
  [
    'replaced by one from this device',
    async () => {
      const next = await photoIdOf(jpegOf(9));
      answer = () => json({ id: 'r1', photo: next });
      await putPhoto('r1', jpegOf(9));
      return next;
    },
  ],
  [
    'replaced by one that the API took something out of',
    async () => {
      answer = () => json({ id: 'r1', photo: OTHER });
      await putPhoto('r1', jpegOf(9));
    },
  ],
  [
    'replaced elsewhere',
    async () => {
      answer = () => picture(jpegOf(9), OTHER);
      await getPhoto({ id: 'r1', photo: OTHER });
      return OTHER;
    },
  ],
  [
    'removed',
    async () => {
      answer = () => json({ id: 'r1' });
      await deletePhoto('r1');
    },
  ],
  ['deleted with its recipe', () => withRecipeService({ deleted: true }, () => deleteRecipe('r1', 'cosmos'))],
  [
    'lost to a reset of the samples',
    () =>
      withRecipeService({ restoredCount: 1, recipes: [{ id: 'r1' }] }, () => restoreSampleRecipes('reset', 'cosmos')),
  ],
  [
    'removed elsewhere, which the next list tells',
    () =>
      withRecipeService({ storage: 'cosmos', recipes: [{ id: 'r1' }, { id: 'r2', photo: PHOTO }] }, () =>
        loadRecipes('cosmos')
      ),
  ],
];

for (const [name, change] of GONE) {
  for (const where of ['Cache Storage', 'memory']) {
    test(`a picture that was ${name} leaves this device at once (kept in ${where})`, async () => {
      if (where === 'memory') fake.remove();
      // Two recipes with the same picture, such as a recipe and its duplicate.
      answer = () => picture(jpegOf(1), PHOTO);
      await getPhoto({ id: 'r1', photo: PHOTO });
      await getPhoto({ id: 'r2', photo: PHOTO });

      const now = await change();
      const { userId } = getCurrentSession();
      const kept = async (recipeId, photo) => (await keptPhoto({ userId, recipeId, photo })) !== null;
      assert.equal(await kept('r1', PHOTO), false, 'the old picture is still here');
      assert.equal(await kept('r2', PHOTO), true, 'the picture of the other recipe went too');
      if (now) assert.equal(await kept('r1', now), true, 'the new picture is not kept');
      if (where === 'Cache Storage') assert.equal(fake.stored(KEPT).length, now ? 2 : 1);
    });
  }
}

test('a storage that cannot be emptied does not undo what was done in the account', async () => {
  const realError = console.error;
  const logged = [];
  console.error = (...args) => void logged.push(args);
  try {
    fake.refuseWith(new DOMException('no', 'UnknownError'));
    answer = () => json({ id: 'r1' });
    assert.deepEqual((await deletePhoto('r1')).recipe, { id: 'r1' });
    assert.equal(logged.length, 1);
  } finally {
    console.error = realError;
    fake.refuseWith(null);
  }
});

test('signing out removes the pictures from this device, and the next user gets none of them', async () => {
  answer = () => picture(jpegOf(), PHOTO);
  await getPhoto({ id: 'r1', photo: PHOTO });
  assert.equal(fake.stored(KEPT).length, 1);
  await signOut();
  assert.deepEqual(fake.stored(KEPT), []);
  await signInAs(BOB);
  await getPhoto({ id: 'r1', photo: PHOTO });
  assert.equal(sent.length, 2, 'Bob was shown what was kept for Alice');
});

test('an app that starts signed out removes what a closed tab left behind', async () => {
  answer = () => picture(jpegOf(), PHOTO);
  await getPhoto({ id: 'r1', photo: PHOTO });
  // Closing the tab: this browser session's memory of the sign-in is gone, the kept pictures are not.
  undo();
  sessionStorage.clear();
  const undoMsal = replaceMsalClientForTests(fakeMsal({}).create);
  undo = undoMsal;
  const start = await initializeAuth();
  assert.equal(start.session, null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.stored(KEPT), []);
});

test('a download that ends after the sign-out is not kept', async () => {
  let finish;
  let asked;
  const wasAsked = new Promise((resolve) => (asked = resolve));
  answer = () => {
    asked();
    return new Promise((resolve) => (finish = () => resolve(picture(jpegOf(), PHOTO))));
  };
  const loading = getPhoto({ id: 'r1', photo: PHOTO });
  await wasAsked;
  await signOut();
  finish();
  await loading;
  assert.deepEqual(fake.stored(KEPT), []);
});

for (const [name, take] of [
  ['is missing', () => fake.remove()],
  ['is refused', () => fake.refuseWith(new DOMException('no', 'SecurityError'))],
  ['is full', () => fake.refuseWith(new DOMException('no', 'QuotaExceededError'))],
]) {
  test(`everything works when Cache Storage ${name}: pictures are kept in memory until the sign-out`, async () => {
    take();
    answer = () => picture(jpegOf(), PHOTO);
    await getPhoto({ id: 'r1', photo: PHOTO });
    await getPhoto({ id: 'r1', photo: PHOTO });
    assert.equal(sent.length, 1);
    await signOut();
    await signInAs(ALICE);
    await getPhoto({ id: 'r1', photo: PHOTO });
    assert.equal(sent.length, 2);
  });
}

test('a photo is the first 16 hex characters of the SHA-256, and nothing else gets past the check', async () => {
  // SHA-256 of "abc", from FIPS 180-2.
  assert.equal(await photoIdOf(new Blob(['abc'])), 'ba7816bf8f01cfea');
  const ids = { recipeId: () => 'r1', ingredientId: () => 'i1', userId: 'u1' };
  const photoOf = (photo) => sanitizeRecipe({ id: 'r1', title: 'Soup', photo }, ids, '2026-01-01T00:00:00Z').photo;
  assert.equal(photoOf(PHOTO), PHOTO);
  for (const bad of ['../../../etc/passwd', 'AAAAAAAAAAAAAAAA', `${PHOTO}\n`, `${PHOTO}a`, '"><script>', 5, null, {}]) {
    assert.equal(photoOf(bad), undefined, JSON.stringify(bad));
  }
});
