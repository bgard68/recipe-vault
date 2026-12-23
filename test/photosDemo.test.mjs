// Pictures in the demo, which stay in this browser: kept with their recipe, and gone with it, with a
// reset of the samples and with delete-all, but not on leaving the demo, which keeps the recipes too.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { signOut } from '../src/api/authApi.ts';
import { startDemo } from '../src/api/authDemo.ts';
import { deletePhoto, getPhoto, putPhoto } from '../src/api/photosApi.ts';
import {
  createRecipe,
  deleteAllMyData,
  deleteRecipe,
  importRecipes,
  loadRecipes,
  restoreSampleRecipes,
  updateRecipe,
} from '../src/api/recipesApi.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { photoIdOf } from '../src/utils/photoFormat.ts';
import { bytesOf, installFakeCaches, jpegOf } from './support/photos.mjs';

const MODE = 'browser-local';
const PICTURES = 'recipe-vault.local-photos.v1';
const DEMO_KEY = 'recipe-vault.recipes.v3.demo-user';
const [SAMPLE, OTHER_SAMPLE] = DEMO_RECIPES;
const INPUT = { title: 'Pie', ingredients: [], steps: [], tags: [] };

const realError = console.error;
const realFetch = globalThis.fetch;
let fake;

beforeEach(() => {
  fake = installFakeCaches();
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = () => assert.fail('the demo sent a request');
  startDemo();
});
afterEach(async () => {
  await signOut();
  fake.remove();
  localStorage.clear();
  console.error = realError;
  globalThis.fetch = realFetch;
});

const recipeNow = async (id) => (await loadRecipes(MODE)).recipes.find((r) => r.id === id);

test('a picture is kept with its recipe, and an edit of the recipe leaves it', async () => {
  const jpeg = jpegOf(3);
  const { recipe } = await putPhoto(SAMPLE.id, jpeg);
  assert.equal(recipe.photo, await photoIdOf(jpeg));
  await updateRecipe(SAMPLE.id, { title: 'New title' }, recipe, MODE);
  const stored = await recipeNow(SAMPLE.id);
  assert.equal(stored.photo, recipe.photo);
  assert.deepEqual(await bytesOf(await getPhoto(stored)), await bytesOf(jpeg));
});

test('a new picture replaces the old one, and only that one', async () => {
  await putPhoto(OTHER_SAMPLE.id, jpegOf(1));
  await putPhoto(SAMPLE.id, jpegOf(1));
  const { recipe } = await putPhoto(SAMPLE.id, jpegOf(2));
  assert.equal(fake.stored(PICTURES).length, 2);
  assert.deepEqual(await bytesOf(await getPhoto(recipe)), await bytesOf(jpegOf(2)));
  assert.deepEqual(await bytesOf(await getPhoto(await recipeNow(OTHER_SAMPLE.id))), await bytesOf(jpegOf(1)));
});

test('a removed picture is gone from the recipe and from this browser', async () => {
  await putPhoto(SAMPLE.id, jpegOf());
  const { recipe } = await deletePhoto(SAMPLE.id);
  assert.equal(recipe.photo, undefined);
  assert.deepEqual(fake.stored(PICTURES), []);
});

test('the picture goes with a deleted recipe, and no other picture does', async () => {
  await putPhoto(SAMPLE.id, jpegOf(1));
  await putPhoto(OTHER_SAMPLE.id, jpegOf(2));
  await deleteRecipe(SAMPLE.id, MODE);
  assert.equal(fake.stored(PICTURES).length, 1);
  await getPhoto(await recipeNow(OTHER_SAMPLE.id));
});

test('resetting the samples puts the original back without the picture; a recipe of the user keeps its own', async () => {
  const { recipe: own } = await createRecipe(INPUT, MODE, () => 'key');
  await putPhoto(own.id, jpegOf(1));
  await putPhoto(SAMPLE.id, jpegOf(2));
  await restoreSampleRecipes('reset', MODE);
  assert.equal((await recipeNow(SAMPLE.id)).photo, undefined);
  assert.equal(fake.stored(PICTURES).length, 1);
  await getPhoto(await recipeNow(own.id));
});

test('adding only the missing samples leaves the pictures of the others', async () => {
  await putPhoto(SAMPLE.id, jpegOf());
  await deleteRecipe(OTHER_SAMPLE.id, MODE);
  await restoreSampleRecipes('missing', MODE);
  assert.ok(await recipeNow(OTHER_SAMPLE.id), 'the test did not restore anything');
  await getPhoto(await recipeNow(SAMPLE.id));
});

test('delete-all removes the pictures, and rejects when it cannot', async () => {
  await putPhoto(SAMPLE.id, jpegOf());
  fake.refuseWith(new DOMException('no', 'SecurityError'));
  await assert.rejects(deleteAllMyData(MODE, ['recipes']), { name: 'BrowserStorageError' });
  assert.ok(await recipeNow(SAMPLE.id), 'the recipes went although the pictures are still here');
  fake.refuseWith(null);
  await deleteAllMyData(MODE, ['recipes']);
  assert.deepEqual(fake.stored(PICTURES), []);
});

test('leaving the demo keeps the recipes and their pictures', async () => {
  await putPhoto(SAMPLE.id, jpegOf(4));
  await updateRecipe(SAMPLE.id, { title: 'Mine now' }, SAMPLE, MODE);
  await signOut();
  startDemo();
  const kept = await recipeNow(SAMPLE.id);
  assert.equal(kept.title, 'Mine now');
  assert.deepEqual(await bytesOf(await getPhoto(kept)), await bytesOf(jpegOf(4)));
});

test('the 101st picture is refused, but one of the hundred can be replaced', async () => {
  const many = Array.from({ length: 101 }, (_, i) => ({ ...SAMPLE, id: `r${i}`, photo: i < 100 ? 'a'.repeat(16) : undefined }));
  localStorage.setItem(DEMO_KEY, JSON.stringify(many));
  await assert.rejects(putPhoto('r100', jpegOf()), { status: 422 });
  assert.deepEqual(fake.stored(PICTURES), []);
  await putPhoto('r0', jpegOf());
});

test('a picture whose recipe was deleted in another tab is a 404 and leaves nothing behind', async () => {
  await assert.rejects(putPhoto('gone', jpegOf()), { status: 404 });
  assert.deepEqual(fake.stored(PICTURES), []);
});

test('leaving the demo while a picture is being saved leaves none behind', async () => {
  const saving = assert.rejects(putPhoto(SAMPLE.id, jpegOf()), { name: 'SessionChangedError' });
  await signOut();
  await saving;
  assert.deepEqual(fake.stored(PICTURES), []);
  startDemo();
  assert.equal((await recipeNow(SAMPLE.id)).photo, undefined);
});

for (const [name, take] of [
  ['without Cache Storage', () => fake.remove()],
  ['when it is refused', () => fake.refuseWith(new DOMException('no', 'SecurityError'))],
  ['when it is full', () => fake.refuseWith(new DOMException('no', 'QuotaExceededError'))],
]) {
  test(`${name} a picture cannot be saved, and that is said; the recipe is as it was`, async () => {
    take();
    await assert.rejects(putPhoto(SAMPLE.id, jpegOf()), { name: 'BrowserStorageError' });
    assert.equal((await recipeNow(SAMPLE.id)).photo, undefined);
    await deleteRecipe(SAMPLE.id, MODE);
    assert.equal(await recipeNow(SAMPLE.id), undefined);
  });
}

test('a picture the browser threw away is a 404', async () => {
  const { recipe } = await putPhoto(SAMPLE.id, jpegOf());
  await globalThis.caches.delete(PICTURES);
  await assert.rejects(getPhoto(recipe), { status: 404 });
});

test('an imported recipe never names a picture', async () => {
  const { recipes } = await importRecipes([{ ...INPUT, photo: 'a'.repeat(16) }], MODE, () => 'key');
  assert.equal(recipes[0].photo, undefined);
});
