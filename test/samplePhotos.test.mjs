// The sample recipes' photos are files of the app, found by the recipe's id: every sample has one, on its
// card and in its window, and none of them comes from another site.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { RecipeDetailIntro } from '../src/components/RecipeDetailIntro.tsx';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';

// The photos are only named here, never fetched.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

afterEach(cleanup);

const noop = () => undefined;
const VIEWS = {
  'the card': (recipe) => h(RecipeCard, { recipe, onOpen: noop, onToggleFavorite: noop }),
  'the recipe window': (recipe) => h(RecipeDetailIntro, { recipe, servings: 2, setServings: noop, onRate: noop }),
};
const FOLDER = new URL('../src/assets/sampleRecipes/', import.meta.url).href;

/** The address of the photo a view shows for a recipe, or null. */
function photoOf(view, recipe) {
  render(view(recipe));
  const address = document.querySelector('img')?.getAttribute('src') ?? null;
  cleanup();
  return address;
}

for (const [name, view] of Object.entries(VIEWS)) {
  test(`${name} of every sample shows a photo of its own, which is in the project`, () => {
    const photos = INITIAL_RECIPES.map((sample) => photoOf(view, sample));
    for (const [i, photo] of photos.entries()) {
      assert.ok(photo?.startsWith(FOLDER), `${INITIAL_RECIPES[i].title}: ${photo}`);
      assert.equal(readFileSync(new URL(photo)).toString('latin1', 8, 12), 'WEBP', photo);
    }
    assert.equal(new Set(photos).size, INITIAL_RECIPES.length);
  });

  test(`${name} of a sample shows the user's own photo when there is one`, () => {
    const own = 'https://photos.example.test/mine.jpg';
    assert.equal(photoOf(view, { ...INITIAL_RECIPES[0], imageUrl: own }), own);
  });

  test(`${name} shows no sample's photo for a renamed sample or another recipe of the same name`, () => {
    const [sample] = INITIAL_RECIPES;
    assert.equal(photoOf(view, { ...sample, title: 'Apple Pie' }), null);
    assert.equal(photoOf(view, { ...sample, id: 'recipe-1' }), null);
  });
}

test('a sample from before the ids changed shows its photo too', () => {
  const [sample] = INITIAL_RECIPES;
  const legacy = { ...sample, id: sample.id.replace('seed-', 'demo-') };
  assert.equal(photoOf(VIEWS['the card'], legacy), photoOf(VIEWS['the card'], sample));
});
