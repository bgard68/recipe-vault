// What the public list says beside its recipes (which of the app's they replace, which are turned off, whose
// photo they have), from an answer that is not trusted. And the owner's calls for links and places.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { listPublications, saveBuiltIns, savePublication, savePublicationPlaces } from '../src/api/publicationsApi.ts';
import { copyOf } from '../src/api/publicCopies.ts';
import { loadPublicDemo, loadPublicRecipes } from '../src/api/publicRecipesApi.ts';
import {
  forgetPublicRecipesForTests,
  getPublicDemo,
  publicPhotoOf,
  reloadPublicRecipes,
} from '../src/api/publicRecipesStore.ts';
import { localFollowPublicRecipes, localLoadRecipes } from '../src/api/recipesLocal.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { SAMPLE_PHOTOS } from '../src/data/samplePhotos.ts';

const A = 'seed-pub-aaaaaaaaaaaaaaaa';
const B = 'seed-pub-bbbbbbbbbbbbbbbb';
const S = DEMO_RECIPES.find(({ id }) => SAMPLE_PHOTOS[id]).id;
const OTHER = DEMO_RECIPES.find(({ id }) => id !== S).id;
const VISITOR = { userId: 'demo-user', provider: 'local-preview', storage: 'browser-local' };
const realFetch = globalThis.fetch;
const realError = console.error;
let sent;
let answer;

const json = (body) => new Response(JSON.stringify(body));
const recipe = (id, more) => ({ id, inDemo: true, title: 'Pie', ingredients: [], steps: [], tags: [], ...more });
const read = (body) => {
  answer = () => json(body);
  return loadPublicDemo();
};
const storedIds = () => JSON.parse(localStorage.getItem('recipe-vault.recipes.v3.demo-user')).map(({ id }) => id);

beforeEach(() => {
  localStorage.clear();
  forgetPublicRecipesForTests();
  sent = [];
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = async (url, init) => {
    sent.push({ path: new URL(url, 'http://localhost').pathname, method: init.method, body: init.body });
    return answer();
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
  setCurrentSession(null);
});

test('a recipe says what it replaces and that it has the photo of the app, and an ordinary one says neither', async () => {
  const { recipes, hidden } = await read({
    recipes: [recipe(A, { replaces: S, appPhoto: true }), recipe(B)],
    hidden: [OTHER],
  });
  assert.deepEqual([recipes[0].replaces, recipes[0].appPhoto, hidden], [S, true, [OTHER]]);
  for (const field of ['replaces', 'appPhoto', 'appPhotoOf']) assert.equal(field in recipes[1], false);
  assert.deepEqual((await read({ recipes: [] })).hidden, []);
});

test('an ID that is none of the app’s is neither replaced nor turned off', async () => {
  const hostile = ['__proto__', 'constructor', 'seed-not-there', A, '', 7, null, {}, [S], `${S} `];
  const { recipes, hidden } = await read({
    recipes: hostile.map((replaces, i) => recipe(`seed-pub-${String(i).repeat(16)}`, { replaces, appPhoto: true })),
    hidden: [...hostile, S, S],
  });
  assert.deepEqual(hidden, [S]);
  assert.equal(recipes.length, hostile.length);
  assert.ok(recipes.every((one) => !('replaces' in one) && !('appPhoto' in one)));
});

test('of two that replace the same one the first does, and the second is an ordinary recipe', async () => {
  const { recipes } = await read({ recipes: [recipe(A, { replaces: S }), recipe(B, { replaces: S, appPhoto: true })] });
  assert.equal(recipes[0].replaces, S);
  assert.deepEqual(['replaces' in recipes[1], 'appPhoto' in recipes[1]], [false, false]);
});

test('one that only new accounts get replaces nothing in the demo', async () => {
  const { recipes } = await read({ recipes: [recipe(A, { inDemo: false, replaces: S })] });
  assert.equal('replaces' in recipes[0], false);
});

test('a list of hidden ones that is none, or far too long, fails the whole read', async () => {
  for (const hidden of ['all', { 0: S }, Array(101).fill(S)]) await assert.rejects(read({ recipes: [], hidden }));
  answer = () => json({ recipes: [recipe(A)], hidden: [S] });
  await reloadPublicRecipes();
  answer = () => json({ recipes: [], hidden: 'all' });
  await reloadPublicRecipes();
  assert.deepEqual([getPublicDemo().recipes.length, getPublicDemo().hidden], [1, [S]], 'what was read before stays');
});

test('the recipes alone are still an array', async () => {
  answer = () => json({ recipes: [recipe(A)], hidden: [S] });
  assert.deepEqual((await loadPublicRecipes()).map(({ id }) => id), [A]);
});

test('a recipe for new accounts only shows the photo of the app it names, until it is renamed', async () => {
  answer = () => json({ recipes: [recipe(A, { inDemo: false, appPhoto: true, appPhotoOf: S })] });
  await reloadPublicRecipes();
  assert.equal(publicPhotoOf(A, 'Pie'), SAMPLE_PHOTOS[S]);
  assert.equal(publicPhotoOf(A, 'Cake'), undefined);
});

test('whose photo it is counts only for an ID of the app, outside the demo and with the photo of the app', async () => {
  const base = { inDemo: false, appPhoto: true, appPhotoOf: S };
  for (const more of [
    { appPhotoOf: '__proto__' },
    { appPhotoOf: 'seed-not-there' },
    { appPhotoOf: [S] },
    { inDemo: true },
    { inDemo: undefined },
    { appPhoto: false },
    { appPhoto: 'true' },
  ]) {
    answer = () => json({ recipes: [recipe(A, { ...base, ...more })] });
    await reloadPublicRecipes();
    assert.equal('appPhotoOf' in getPublicDemo().recipes[0], false, JSON.stringify(more));
    assert.equal(publicPhotoOf(A, 'Pie'), undefined);
  }
});

test('one that was turned off but that new accounts get is listed, and still is not in the demo', async () => {
  setCurrentSession(VISITOR);
  localLoadRecipes();
  const shown = await read({ recipes: [recipe(A, { replaces: S, appPhoto: true })], hidden: [] });
  localFollowPublicRecipes(shown.recipes, 1, {}, shown.hidden);
  assert.deepEqual([storedIds().includes(A), storedIds().includes(S)], [true, false]);

  const off = await read({
    recipes: [recipe(A, { inDemo: false, appPhoto: true, appPhotoOf: S }), recipe(B, { inDemo: false })],
    hidden: [S],
  });
  assert.equal(off.recipes.length, 2);
  localFollowPublicRecipes(off.recipes, 2, {}, off.hidden);
  for (const id of [A, B, S]) assert.equal(storedIds().includes(id), false, id);
});

test('none of it is stored in a copy', () => {
  setCurrentSession(VISITOR);
  const extra = { replaces: S, appPhoto: true, appPhotoOf: S };
  const copy = copyOf(recipe(A, extra), 'demo-user', 'now');
  localLoadRecipes();
  localFollowPublicRecipes([recipe(A, { ...extra, notes: '' })], 1);
  const stored = JSON.parse(localStorage.getItem('recipe-vault.recipes.v3.demo-user')).find(({ id }) => id === A);
  for (const field of Object.keys(extra)) assert.deepEqual([field in copy, field in stored], [false, false]);
});

const PUBLICATION = {
  recipeId: 'r/1',
  publicId: A,
  title: 'Pie',
  inDemo: true,
  forNewAccounts: false,
  includesNotes: false,
  photo: null,
  publishedAt: '2026-01-02T00:00:00Z',
  changed: false,
  notesChanged: false,
  photoChanged: false,
};
const LINK = { builtInId: S, recipeId: 'r1', hidden: false, copiedPhoto: 'aaaaaaaaaaaaaaaa', keepBoth: [] };

test('the owner changes links in one request, and gets all there are', async () => {
  answer = () => json({ builtIns: [LINK] });
  const changes = [{ builtInId: S, recipeId: null }, { builtInId: OTHER, hidden: true, keepBoth: ['r2'] }];
  assert.deepEqual(await saveBuiltIns(changes), [LINK]);
  const [{ path, method, body }] = sent;
  assert.deepEqual([method, path, JSON.parse(body)], ['PUT', '/api/publications/built-ins', { changes }]);
  answer = () => json({});
  await assert.rejects(saveBuiltIns(changes));
});

test('the places of a public recipe are sent alone', async () => {
  answer = () => json(PUBLICATION);
  assert.deepEqual(await savePublicationPlaces('r/1', { ...PUBLICATION, inDemo: false, forNewAccounts: true }), PUBLICATION);
  const [{ path, method, body }] = sent;
  assert.deepEqual([method, path], ['PUT', '/api/recipes/r%2F1/publication/places']);
  assert.deepEqual(JSON.parse(body), { inDemo: false, forNewAccounts: true });
});

test('the photo of the app is asked for only when it is wanted', async () => {
  answer = () => json({ ...PUBLICATION, appPhoto: true });
  const choices = { inDemo: true, forNewAccounts: false, notes: null, photo: null };
  assert.equal((await savePublication('r1', { ...choices, appPhoto: true })).appPhoto, true);
  await savePublication('r1', { ...choices, appPhoto: false });
  assert.deepEqual(sent.map(({ body }) => JSON.parse(body)), [{ ...choices, appPhoto: true }, choices]);
});

test('an API from before the links is told from one that has none', async () => {
  answer = () => json({ publications: [], limit: 20 });
  assert.equal((await listPublications()).builtIns, undefined);
  answer = () => json({ publications: [], limit: 50, newAccountsLimit: 20, photosLimit: 20, builtIns: [] });
  assert.deepEqual(await listPublications(), {
    publications: [],
    limit: 50,
    newAccountsLimit: 20,
    photosLimit: 20,
    builtIns: [],
  });
});
