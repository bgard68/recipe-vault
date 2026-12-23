// The card of a recipe without a photo shows the photo of its type, which only the stylesheet names: a
// type added without one, or a file renamed, would leave a plain card and no error anywhere.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { RECIPE_CATEGORIES } from '../src/types/recipe.ts';
import { readRules } from './support/stylesheet.mjs';

afterEach(cleanup);

const card = (category, imageUrl) =>
  h(RecipeCard, {
    recipe: {
      id: 'r1', userId: 'u1', title: 'Soup', description: '', category, difficulty: 'Easy', prepTime: 5, cookTime: 10,
      servings: 2, rating: 0, favorite: false, tags: [], ingredients: [], steps: [], notes: '', imageUrl,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    },
    onOpen: () => undefined,
    onToggleFavorite: () => undefined,
  });

/** The photo files the stylesheet gives the card on the page. */
const typePhotos = () =>
  readRules('recipeTypePhotos.css')
    .filter(({ selectors, style }) => style['background-image'] && document.querySelector(selectors.join()))
    .map(({ style }) => style['background-image'].match(/url\('(.+)'\)$/)[1]);

test('every recipe type has a photo of its own, which is in the project', () => {
  const files = RECIPE_CATEGORIES.map((category) => {
    render(card(category));
    const photos = typePhotos();
    assert.equal(photos.length, 1, category);
    cleanup();
    return photos[0];
  });
  assert.equal(new Set(files).size, RECIPE_CATEGORIES.length);
  for (const file of files) {
    const bytes = readFileSync(new URL(`../src/${file}`, import.meta.url));
    assert.equal(bytes.toString('latin1', 8, 12), 'WEBP', file);
  }
});

test("a recipe's own photo is shown instead", () => {
  render(card('Dinner', 'https://photos.example.test/a.jpg'));
  assert.deepEqual(typePhotos(), []);
});
