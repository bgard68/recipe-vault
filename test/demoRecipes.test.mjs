// The recipes that only the public demo has: every demo list gets them, once, and no account and no local
// preview does.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { startDemo } from '../src/api/authDemo.ts';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { sanitizeRecipe } from '../src/api/recipeSanitize.ts';
import { localDeleteRecipe, localLoadRecipes, localRestoreSampleRecipes } from '../src/api/recipesLocal.ts';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { SAMPLE_PHOTOS } from '../src/data/samplePhotos.ts';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';

const OF_ACCOUNTS = JSON.parse(
  readFileSync(new URL('../server/src/RecipeVault.Infrastructure/Samples/sample-recipes.json', import.meta.url), 'utf8')
).map((r) => r.id);
// The photos are only named here, never fetched.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const DEMO_ONLY = [
  'seed-snickerdoodles',
  'seed-saltine-toffee',
  'seed-white-trash',
  'seed-cheesy-chicken-chili',
  'seed-bean-cheese-dip',
  'seed-mexican-chili',
  'seed-neiman-marcus-casserole',
  'seed-lizs-baked-spaghetti',
  'seed-aunt-suzis-meat-loaf',
  'seed-kellis-taco-soup',
  'seed-stampede-soup',
  'seed-sausage-balls',
  'seed-cream-cheese-sausage-balls',
  'seed-sweet-potato-casserole',
  'seed-corned-beef-cabbage',
  'seed-snickerdoodle-cheesecake-bars',
  'seed-sausage-stuffed-crescents',
  'seed-baking-mix-pancakes',
  'seed-baking-mix-biscuits',
  'seed-brownie-cupcakes',
  'seed-cranberry-orange-scones',
  'seed-chocolate-espresso-loaf',
  'seed-chicken-broccoli-bake',
  'seed-chex-mix-1952',
  'seed-chex-mix-1979',
  'seed-chex-mix-betty-crocker',
  'seed-chex-mix-play-party-plan',
];

/** What a picture file of each type starts with, and where. */
const SIGNATURES = { webp: [8, 'WEBP'], jpg: [0, '\xff\xd8\xff'] };

const openLocalPreview = () =>
  setCurrentSession({ userId: 'local-preview-user', provider: 'local-preview', storage: 'browser-local' });
const ids = () => localLoadRecipes().map((r) => r.id);
const demoOnly = (list) => list.filter((id) => DEMO_ONLY.includes(id));

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  setCurrentSession(null);
});

test("a new demo has the accounts' samples and its own", () => {
  startDemo();
  assert.deepEqual(ids(), [...OF_ACCOUNTS, ...DEMO_ONLY]);
});

test('the local preview has the samples of an account, also after restoring them', () => {
  openLocalPreview();
  assert.deepEqual(ids(), OF_ACCOUNTS);
  for (const mode of ['missing', 'reset']) {
    localRestoreSampleRecipes(mode);
    assert.deepEqual(demoOnly(ids()), []);
  }
});

test('a demo from before gets them on the next visit, once, so deleting one lasts', () => {
  const { userId } = startDemo();
  localStorage.setItem(`recipe-vault.recipes.v3.${userId}`, JSON.stringify(INITIAL_RECIPES));
  localStorage.setItem(`recipe-vault.samples.v1.${userId}`, JSON.stringify(OF_ACCOUNTS));
  assert.deepEqual(demoOnly(ids()), DEMO_ONLY);
  localDeleteRecipe(DEMO_ONLY[0]);
  assert.deepEqual(demoOnly(ids()), DEMO_ONLY.slice(1));
});

test('restoring the samples in the demo brings back a deleted one, and the original of an edited one', () => {
  const { userId } = startDemo();
  const [deleted, edited] = DEMO_ONLY;
  const list = localLoadRecipes().filter((r) => r.id !== deleted);
  localStorage.setItem(
    `recipe-vault.recipes.v3.${userId}`,
    JSON.stringify(list.map((r) => (r.id === edited ? { ...r, title: 'Edited' } : r)))
  );
  const titleOf = (id) => localLoadRecipes().find((r) => r.id === id)?.title;

  assert.deepEqual(localRestoreSampleRecipes('missing').recipes.map((r) => r.id), [deleted]);
  assert.equal(titleOf(edited), 'Edited');
  localRestoreSampleRecipes('reset');
  assert.equal(titleOf(edited), 'Christmas Crack');
  assert.equal(ids().length, OF_ACCOUNTS.length + DEMO_ONLY.length);
});

test('they are recipes as the app would save them, with nothing cut off or left out', () => {
  let made = 0;
  const makeId = () => `made-${++made}`;
  for (const recipe of DEMO_RECIPES.filter((r) => DEMO_ONLY.includes(r.id))) {
    const saved = sanitizeRecipe(recipe, { userId: recipe.userId, recipeId: makeId, ingredientId: makeId }, recipe.updatedAt);
    assert.deepEqual(JSON.parse(JSON.stringify(saved)), JSON.parse(JSON.stringify(recipe)));
    assert.equal(new Set(recipe.ingredients.map((i) => i.id)).size, recipe.ingredients.length);
  }
  assert.equal(made, 0);
});

function photoOnCard(recipe) {
  const noop = () => undefined;
  render(h(RecipeCard, { recipe, onOpen: noop, onToggleFavorite: noop }));
  const address = document.querySelector('img')?.getAttribute('src');
  cleanup();
  return address;
}

test('a photo is optional; each there is belongs to one recipe, and is in the project', () => {
  const photos = DEMO_RECIPES.map(photoOnCard).filter((photo) => photo !== undefined);
  assert.deepEqual(photos.toSorted(), Object.values(SAMPLE_PHOTOS).toSorted());
  const folder = new URL('../src/assets/sampleRecipes/', import.meta.url).href;
  assert.deepEqual(photos.map((photo) => photo.slice(folder.length)).toSorted(), readdirSync(new URL(folder)).toSorted());
  for (const photo of photos) {
    assert.ok(photo?.startsWith(folder), photo);
    const [start, signature] = SIGNATURES[photo.split('.').pop()];
    assert.equal(readFileSync(new URL(photo)).toString('latin1', start, start + signature.length), signature, photo);
  }
  assert.equal(new Set(photos).size, photos.length);
});
