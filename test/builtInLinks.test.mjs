// When a copy of one of the app's recipes still counts as the app's, and which of them may be linked. Who
// gets this wrong sends out what nobody asked about, or asks about what is the app's own.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import {
  asNewRecipe,
  hasAppPhoto,
  isUnedited,
  isUneditedCopy,
  mayLink,
  samplesToLink,
} from '../src/utils/builtInRecipes.ts';

const [FIRST, SECOND] = DEMO_RECIPES;
const UPLOADED = 'aaaaaaaaaaaaaaaa';
const OWN = 'bbbbbbbbbbbbbbbb';
const copyOf = (builtIn, more) => ({ ...asNewRecipe(builtIn), id: 'copy', userId: 'u1', ...more });
const link = (more) => ({ builtInId: FIRST.id, recipeId: null, hidden: false, copiedPhoto: null, keepBoth: [], ...more });

test('every recipe of the app is unedited as the copy that the app makes of it', () => {
  for (const builtIn of DEMO_RECIPES) assert.equal(isUnedited(copyOf(builtIn), builtIn), true, builtIn.id);
});

test('a rating or favorite is no edit, and any change of the words is', () => {
  assert.equal(isUnedited(copyOf(FIRST, { rating: 5, favorite: true }), FIRST), true);
  const changes = [{ title: 'Mine' }, { notes: 'Aunt May' }, { steps: ['Mine'] }, { servings: 99 }, { tags: ['mine'] }];
  for (const change of changes) assert.equal(isUnedited(copyOf(FIRST, change), FIRST), false, Object.keys(change)[0]);
  assert.equal(isUnedited(copyOf(SECOND), FIRST), false);
});

test('a photo is the app’s only when it is the very one that was uploaded for the copy', () => {
  const linked = link({ recipeId: 'copy', copiedPhoto: UPLOADED });
  assert.equal(hasAppPhoto(copyOf(FIRST, { photo: UPLOADED }), linked), true);
  assert.equal(hasAppPhoto(copyOf(FIRST, { photo: OWN }), linked), false);
  assert.equal(hasAppPhoto(copyOf(FIRST, { photo: OWN }), link()), false);
  assert.equal(hasAppPhoto(copyOf(FIRST), linked), false);
  assert.equal(hasAppPhoto(copyOf(FIRST, { id: FIRST.id }), link()), true);
});

test('a copy with a photo of the owner’s is not shown by showing the app’s recipe', () => {
  const linked = link({ recipeId: 'copy', copiedPhoto: UPLOADED });
  assert.equal(isUneditedCopy(copyOf(FIRST, { photo: UPLOADED }), FIRST, linked), true);
  assert.equal(isUneditedCopy(copyOf(FIRST), FIRST, linked), true);
  assert.equal(isUneditedCopy(copyOf(FIRST, { photo: OWN }), FIRST, linked), false);
  assert.equal(isUneditedCopy(copyOf(FIRST, { photo: UPLOADED, notes: 'Mine' }), FIRST, linked), false);
});

test('two recipes may be linked only when neither has another link, and a deleted copy is none', () => {
  const recipes = [copyOf(FIRST), copyOf(FIRST, { id: 'other' })];
  const pair = { builtInId: FIRST.id, recipeId: 'other' };
  assert.equal(mayLink(recipes, [], pair), true);
  assert.equal(mayLink(recipes, [link({ recipeId: 'copy' })], pair), false);
  assert.equal(mayLink(recipes, [link({ recipeId: 'other' })], pair), true);
  assert.equal(mayLink(recipes, [link({ builtInId: SECOND.id, recipeId: 'other' })], pair), false);
  assert.equal(mayLink(recipes, [link({ recipeId: 'deleted' })], pair), true);
});

test('only samples in the list that have no link and were not kept apart are linked by themselves', () => {
  const recipes = [copyOf(FIRST, { id: FIRST.id }), copyOf(FIRST, { id: 'other' })];
  assert.deepEqual(samplesToLink(recipes, []), [FIRST.id]);
  assert.deepEqual(samplesToLink(recipes, [link({ recipeId: FIRST.id })]), []);
  assert.deepEqual(samplesToLink(recipes, [link({ recipeId: 'other' })]), []);
  assert.deepEqual(samplesToLink(recipes, [link({ keepBoth: [FIRST.id] })]), []);
  assert.deepEqual(samplesToLink([copyOf(FIRST)], []), []);
});
