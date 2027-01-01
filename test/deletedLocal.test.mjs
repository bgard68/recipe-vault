// Undo of a delete in the demo: the recipe comes back with its picture, its ID and its place among the copies
// of public recipes, and a full storage never loses it. No request is sent.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { signOut } from '../src/api/authApi.ts';
import { startDemo } from '../src/api/authDemo.ts';
import { RestoreRefusedError } from '../src/api/deletedRecipesApi.ts';
import { getPhoto, putPhoto } from '../src/api/photosApi.ts';
import { forgetPublicRecipesForTests } from '../src/api/publicRecipesStore.ts';
import {
  deleteAllMyData,
  deleteRecipe,
  loadRecipes,
  restoreDeletedRecipe,
  restoreSampleRecipes,
} from '../src/api/recipesApi.ts';
import { localFollowPublicRecipes } from '../src/api/recipesLocal.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { bytesOf, installFakeCaches, jpegOf } from './support/photos.mjs';

const MODE = 'browser-local';
const PICTURES = 'recipe-vault.local-photos.v1';
const LIST = 'recipe-vault.recipes.v3.demo-user';
const GIVEN = 'recipe-vault.public.v1.demo-user';
const COPY = 'seed-pub-aaaaaaaaaaaaaaaa';
const [SAMPLE, OTHER_SAMPLE] = DEMO_RECIPES;

const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const realError = console.error;
const realFetch = globalThis.fetch;
let fake;

/** Makes the browser refuse to store `key`; returns the way to allow it again. */
function refuse(key) {
  const real = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => real.getItem(k),
      removeItem: (k) => real.removeItem(k),
      clear: () => real.clear(),
      setItem: (k, value) => {
        if (k === key) throw new DOMException('full', 'QuotaExceededError');
        real.setItem(k, value);
      },
    },
  });
  return () => Object.defineProperty(globalThis, 'localStorage', realStorage);
}

beforeEach(() => {
  fake = installFakeCaches();
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = () => assert.fail('the demo sent a request');
  forgetPublicRecipesForTests();
  startDemo();
});
afterEach(async () => {
  Object.defineProperty(globalThis, 'localStorage', realStorage);
  await signOut();
  fake.remove();
  localStorage.clear();
  console.error = realError;
  globalThis.fetch = realFetch;
});

const list = async () => (await loadRecipes(MODE)).recipes;
const recipeNow = async (id) => (await list()).find((r) => r.id === id);
const undo = (deleted) => restoreDeletedRecipe(deleted, MODE);

const offer = (more) => ({
  id: COPY,
  inDemo: true,
  title: 'Pie',
  description: '',
  category: 'Dessert',
  difficulty: 'Easy',
  prepTime: 1,
  cookTime: 2,
  servings: 4,
  tags: [],
  ingredients: [{ id: 'i1', amount: '1', unit: 'cup', item: 'Flour' }],
  steps: ['Bake'],
  notes: '',
  ...more,
});
let reads = 0;
const follow = (...offered) => localFollowPublicRecipes(offered, ++reads);

test('a deleted recipe is gone with its picture, and undo brings both back under the same ID', async () => {
  const { recipe } = await putPhoto(SAMPLE.id, jpegOf(3));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  assert.equal(deleted.recipeId, SAMPLE.id);
  assert.equal(await recipeNow(SAMPLE.id), undefined);
  assert.deepEqual(fake.stored(PICTURES), []);

  const restored = await undo(deleted);
  assert.deepEqual([restored.newId, restored.etag], [false, null]);
  const stored = await recipeNow(SAMPLE.id);
  assert.deepEqual(stored, recipe);
  assert.deepEqual(restored.recipe, stored);
  assert.deepEqual(await bytesOf(await getPhoto(stored)), await bytesOf(jpegOf(3)));
});

test('a second undo finds nothing, and two at once put back one recipe', async () => {
  const before = (await list()).length;
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  const [first, second] = await Promise.all([undo(deleted), undo(deleted)]);
  assert.equal(first, second);
  await assert.rejects(undo(deleted), { status: 404 });
  assert.equal((await list()).length, before);
});

test('only the last deleted recipe can be put back', async () => {
  const first = await deleteRecipe(SAMPLE.id, MODE);
  const second = await deleteRecipe(OTHER_SAMPLE.id, MODE);
  await assert.rejects(undo(first), { status: 404 });
  await undo(second);
  assert.ok(await recipeNow(OTHER_SAMPLE.id));
});

test('a delete that failed leaves the last one to be undone', async () => {
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  await assert.rejects(deleteRecipe('gone', MODE), { status: 404 });
  await undo(deleted);
  assert.ok(await recipeNow(SAMPLE.id));
});

test('with the storage for recipes full, undo says so, leaves no picture behind, and works later', async () => {
  await putPhoto(SAMPLE.id, jpegOf(3));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  const allow = refuse(LIST);
  for (let i = 0; i < 2; i++) await assert.rejects(undo(deleted), { name: 'BrowserStorageError', message: /full/ });
  assert.deepEqual(fake.stored(PICTURES), []);
  allow();
  await undo(deleted);
  assert.deepEqual(await bytesOf(await getPhoto(await recipeNow(SAMPLE.id))), await bytesOf(jpegOf(3)));
});

test('with the storage for pictures full, undo says so, and the recipe comes back whole later', async () => {
  await putPhoto(SAMPLE.id, jpegOf(3));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  fake.refuseWith(new DOMException('full', 'QuotaExceededError'));
  await assert.rejects(undo(deleted), { name: 'BrowserStorageError' });
  assert.equal(await recipeNow(SAMPLE.id), undefined, 'a recipe names a picture that is not there');
  fake.refuseWith(null);
  await undo(deleted);
  assert.ok((await recipeNow(SAMPLE.id)).photo);
});

test('a picture that cannot be read at the delete does not stop it; the recipe comes back without one', async () => {
  await putPhoto(SAMPLE.id, jpegOf(3));
  fake.refuseWith(new DOMException('no', 'SecurityError'));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  await undo(deleted);
  const back = await recipeNow(SAMPLE.id);
  assert.equal(back.title, SAMPLE.title);
  assert.equal(back.photo, undefined);
});

test('a copy of a public recipe still follows its updates after an undo', async () => {
  follow(offer());
  const deleted = await deleteRecipe(COPY, MODE);
  follow(offer()); // Meanwhile it is written down as deleted by the visitor.
  await undo(deleted);
  follow(offer({ title: 'Better Pie' }));
  assert.equal((await recipeNow(COPY)).title, 'Better Pie');
});

test('when that cannot be stored, neither is, and the next undo does both', async () => {
  follow(offer());
  const deleted = await deleteRecipe(COPY, MODE);
  follow(offer());
  const written = localStorage.getItem(GIVEN);
  const allow = refuse(LIST);
  await assert.rejects(undo(deleted), { name: 'BrowserStorageError' });
  allow();
  assert.equal(localStorage.getItem(GIVEN), written);
  await undo(deleted);
  follow(offer({ title: 'Better Pie' }));
  assert.equal((await recipeNow(COPY)).title, 'Better Pie');
});

test('when its ID was taken meanwhile, it comes back beside the other, with its picture', async () => {
  await putPhoto(SAMPLE.id, jpegOf(3));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  await restoreSampleRecipes('missing', MODE);
  const { recipe, newId } = await undo(deleted);
  assert.equal(newId, true);
  assert.notEqual(recipe.id, SAMPLE.id);
  assert.equal((await recipeNow(SAMPLE.id)).photo, undefined);
  assert.deepEqual(await bytesOf(await getPhoto(await recipeNow(recipe.id))), await bytesOf(jpegOf(3)));
});

test('with a hundred other pictures it is refused for that, and stays held', async () => {
  await putPhoto(SAMPLE.id, jpegOf(3));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  const many = Array.from({ length: 100 }, (_, i) => ({ ...OTHER_SAMPLE, id: `r${i}`, photo: 'a'.repeat(16) }));
  localStorage.setItem(LIST, JSON.stringify(many));
  const err = await undo(deleted).catch((e) => e);
  assert.ok(err instanceof RestoreRefusedError);
  assert.equal(err.limit, 'photos');
  localStorage.setItem(LIST, JSON.stringify(many.slice(1)));
  await undo(deleted);
  assert.ok(await recipeNow(SAMPLE.id));
});

test('after Delete My Data, and in the next session, nothing comes back', async () => {
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  await deleteAllMyData(MODE, ['recipes']);
  await assert.rejects(undo(deleted), { status: 404 });
  assert.deepEqual(await list(), []);

  localStorage.clear();
  const again = await deleteRecipe(SAMPLE.id, MODE);
  await signOut();
  startDemo();
  await assert.rejects(undo(again), { name: 'SessionChangedError' });
  assert.equal(await recipeNow(SAMPLE.id), undefined);
});

test('deleting only the shopping list leaves the undo', async () => {
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  await deleteAllMyData(MODE, ['shoppingList']);
  await undo(deleted);
  assert.ok(await recipeNow(SAMPLE.id));
});

test('leaving the demo while an undo runs puts nothing back and leaves no picture', async () => {
  await putPhoto(SAMPLE.id, jpegOf(3));
  const deleted = await deleteRecipe(SAMPLE.id, MODE);
  const undoing = assert.rejects(undo(deleted), { name: 'SessionChangedError' });
  await signOut();
  await undoing;
  assert.deepEqual(fake.stored(PICTURES), []);
  startDemo();
  assert.equal(await recipeNow(SAMPLE.id), undefined);
});
