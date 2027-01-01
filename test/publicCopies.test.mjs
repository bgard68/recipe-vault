// The demo's copies of the owner's public recipes, in the browser's real storage: they follow updates and
// removal until the visitor changes them, and nothing the visitor did is undone, in this tab or another.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { forgetPublicRecipesForTests, reloadPublicRecipes } from '../src/api/publicRecipesStore.ts';
import {
  localDeleteAllMyData,
  localDeleteRecipe,
  localFollowPublicRecipes,
  localGetRecipe,
  localImportRecipes,
  localLoadRecipes,
  localRestoreSampleRecipes,
  localSetPhoto,
  localUpdateRecipe,
} from '../src/api/recipesLocal.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';

const A = 'seed-pub-aaaaaaaaaaaaaaaa';
const B = 'seed-pub-bbbbbbbbbbbbbbbb';
const LIST = 'recipe-vault.recipes.v3.demo-user';
const GIVEN = 'recipe-vault.public.v1.demo-user';
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const realFetch = globalThis.fetch;
const realError = console.error;

const offer = (id, more) => ({
  id,
  inDemo: true,
  title: 'Pie',
  description: '',
  category: 'Dessert',
  difficulty: 'Easy',
  prepTime: 1,
  cookTime: 2,
  servings: 4,
  tags: ['sweet'],
  ingredients: [{ id: 'ing-1', amount: '1', unit: 'cup', item: 'Flour' }],
  steps: ['Bake'],
  notes: '',
  ...more,
});
/** When a list was read: each later than the last, and none later than now. */
let reads = 0;
const follow = (...offered) => localFollowPublicRecipes(offered, ++reads);
const ids = () => localLoadRecipes().map((r) => r.id);
const copies = () => ids().filter((id) => id.startsWith('seed-pub-'));
const titleOf = (id) => localGetRecipe(id).recipe.title;
const edit = (id, input) => localUpdateRecipe(id, input, localGetRecipe(id).recipe);

beforeEach(() => {
  localStorage.clear();
  forgetPublicRecipesForTests();
  setCurrentSession({ userId: 'demo-user', provider: 'local-preview', storage: 'browser-local' });
  localLoadRecipes(); // The first visit: the built-in recipes are there before any public one.
});
afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', realStorage);
  globalThis.fetch = realFetch;
  console.error = realError;
  setCurrentSession(null);
});

test('a new one is added once beside the built-in recipes, without the owner photo or a rating', () => {
  follow(offer(A, { photo: 'cccccccccccccccc' }), offer(B, { inDemo: false }));
  follow(offer(A, { photo: 'cccccccccccccccc' }));
  assert.deepEqual(copies(), [A]);
  assert.equal(ids().length, DEMO_RECIPES.length + 1);
  const { recipe } = localGetRecipe(A);
  assert.deepEqual([recipe.photo, recipe.rating, recipe.favorite, recipe.userId], [undefined, 0, false, 'demo-user']);
  assert.equal('inDemo' in JSON.parse(localStorage.getItem(LIST)).find((r) => r.id === A), false);
});

test('an unchanged copy follows an update, and keeps the favorite and rating of the visitor', () => {
  follow(offer(A));
  edit(A, { favorite: true, rating: 4 });
  follow(offer(A, { title: 'Better Pie', steps: ['Mix', 'Bake'] }));
  const { recipe } = localGetRecipe(A);
  assert.deepEqual([recipe.title, recipe.steps, recipe.favorite, recipe.rating], ['Better Pie', ['Mix', 'Bake'], true, 4]);
  follow(offer(A, { title: 'Best Pie' }));
  assert.equal(titleOf(A), 'Best Pie');
});

test('a copy goes when the recipe is no longer in the demo, and comes back with it', () => {
  follow(offer(A), offer(B));
  edit(A, { favorite: true });
  follow(offer(B, { inDemo: false }));
  assert.deepEqual(copies(), []);
  follow(offer(A));
  assert.deepEqual(copies(), [A]);
});

for (const [name, change] of [
  ['title', () => edit(A, { title: 'My Pie' })],
  ['ingredient', () => edit(A, { ingredients: [{ id: 'ing-1', amount: '2', unit: 'cup', item: 'Flour' }] })],
  ['notes', () => edit(A, { notes: 'Mine' })],
  ['picture', () => localSetPhoto(A, 'dddddddddddddddd')],
]) {
  test(`a copy whose ${name} the visitor changed stays through an update and a removal`, () => {
    follow(offer(A));
    change();
    const mine = localGetRecipe(A).recipe;
    follow(offer(A, { description: 'New' }));
    follow();
    follow(offer(A, { description: 'Newer' }));
    assert.deepEqual(localGetRecipe(A).recipe, mine);
  });
}

test('changed is judged against what was given: an edit equal to the newest version is still an edit', () => {
  follow(offer(A));
  edit(A, { title: 'Better Pie' });
  follow(offer(A, { title: 'Better Pie' }));
  follow();
  assert.deepEqual(copies(), [A]);
});

test('an edit that was taken back, or saved without a change, is no change', () => {
  follow(offer(A));
  edit(A, { title: 'My Pie' });
  edit(A, { title: 'Pie', sourceUrl: '', ingredients: [{ id: 'other', amount: '1', unit: 'cup', item: 'Flour' }] });
  follow(offer(A, { title: 'Better Pie' }));
  assert.equal(titleOf(A), 'Better Pie');
});

test('a deleted copy stays deleted through updates and while it is away; a new id is a new recipe', () => {
  follow(offer(A));
  localDeleteRecipe(A);
  follow(offer(A, { title: 'Better Pie' }));
  follow();
  follow(offer(A));
  assert.deepEqual(copies(), []);
  follow(offer(A), offer(B));
  assert.deepEqual(copies(), [B]);
});

test('a visitor who deleted everything while they loaded is given none, then or later', () => {
  localDeleteAllMyData(['recipes']);
  follow(offer(A));
  assert.deepEqual(ids(), []);
  localImportRecipes([{ title: 'Mine' }]);
  follow(offer(A), offer(B));
  assert.deepEqual(copies(), []);
  assert.equal(ids().length, 1);
});

test('a copy that is open is left alone until it is closed', () => {
  follow(offer(A));
  localFollowPublicRecipes([offer(A, { title: 'Better Pie' }), offer(B)], ++reads, { heldId: A });
  assert.equal(titleOf(A), 'Pie');
  localFollowPublicRecipes([offer(B)], ++reads, { heldId: A });
  assert.deepEqual(copies().sort(), [A, B]);
  follow(offer(B));
  assert.deepEqual(copies(), [B]);
});

test('a form opened on the old version saves only what the visitor changed', () => {
  follow(offer(A));
  const seen = localGetRecipe(A).recipe;
  follow(offer(A, { steps: ['Mix', 'Bake'] })); // In another tab.
  localUpdateRecipe(A, { ...seen, title: 'My Pie' }, seen);
  const { recipe } = localGetRecipe(A);
  assert.deepEqual([recipe.title, recipe.steps], ['My Pie', ['Mix', 'Bake']]);
  follow();
  assert.deepEqual(copies(), [A]);
});

test('restoring the samples brings back a deleted copy, resets a changed one, and both follow again', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ recipes: [offer(A), offer(B, { inDemo: false })] }));
  await reloadPublicRecipes();
  follow(offer(A));
  localDeleteRecipe(A);
  follow(offer(A)); // Now it is written down as deleted.
  assert.equal(localRestoreSampleRecipes('missing').restoredCount, 1);
  follow(offer(A, { title: 'Newer Pie' }));
  assert.equal(titleOf(A), 'Newer Pie');
  edit(A, { title: 'My Pie' });
  assert.equal(localRestoreSampleRecipes('missing').restoredCount, 0);
  assert.equal(titleOf(A), 'My Pie');
  localRestoreSampleRecipes('reset');
  assert.equal(titleOf(A), 'Pie');
  assert.deepEqual(copies(), [A]);
  follow(offer(A, { title: 'Better Pie' }));
  assert.equal(titleOf(A), 'Better Pie');
});

/** Storage that refuses to store under `key`. */
function refuse(key, name = 'QuotaExceededError') {
  const real = realStorage.get ? realStorage.get.call(globalThis) : realStorage.value;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => real.getItem(k),
      removeItem: (k) => real.removeItem(k),
      setItem: (k, v) => {
        if (k === key) throw new DOMException('no', name);
        real.setItem(k, v);
      },
    },
  });
}

for (const key of [LIST, GIVEN]) {
  test(`with no room for ${key} nothing changes, and it is added when there is room`, () => {
    const before = ids();
    refuse(key);
    assert.equal(follow(offer(A)), null);
    assert.deepEqual(ids(), before);
    assert.equal(localStorage.getItem(GIVEN), null);
    Object.defineProperty(globalThis, 'localStorage', realStorage);
    follow(offer(A));
    assert.deepEqual(copies(), [A]);
  });
}

test('blocked storage is no failure for the visitor', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: () => {
      throw new DOMException('blocked', 'SecurityError');
    },
  });
  assert.equal(follow(offer(A)), null);
  assert.equal(ids().length, DEMO_RECIPES.length);
});

test('a damaged list is not written over', () => {
  localStorage.setItem(LIST, '{damaged');
  assert.equal(follow(offer(A)), null);
  assert.equal(localStorage.getItem(LIST), '{damaged');
});

test('a clock that was set back does not hold up every later list', () => {
  localStorage.setItem(GIVEN, JSON.stringify({ readAt: Date.now() + 1e9, given: {} }));
  follow(offer(A));
  assert.deepEqual(copies(), [A]);
});

for (const junk of ['{damaged', '[]', '7', '{"given":7}', `{"readAt":"x","given":{"__proto__":"x","${A}":7}}`]) {
  test(`a copy stays, once, when what was given reads ${junk}`, () => {
    follow(offer(A));
    edit(A, { title: 'My Pie' });
    localStorage.setItem(GIVEN, junk);
    follow(offer(A));
    follow();
    assert.deepEqual(copies(), [A]);
    assert.equal(titleOf(A), 'My Pie');
  });
}

test('only the demo gets them', () => {
  setCurrentSession({ userId: 'local-preview-user', provider: 'local-preview', storage: 'browser-local' });
  assert.equal(follow(offer(A)), null);
  assert.deepEqual(copies(), []);
});
