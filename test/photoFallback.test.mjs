// A photo link that does not load: the card shows its no-photo art and the recipe window shows no
// photo, as for a recipe without one. A changed link is tried again.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { RecipeDetailIntro } from '../src/components/RecipeDetailIntro.tsx';

// The photos are only named here, never fetched.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

afterEach(cleanup);

const recipe = (imageUrl) => ({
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
  imageUrl,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});
const noop = () => undefined;
const A = 'https://photos.example.test/a.jpg';
const B = 'https://photos.example.test/b.jpg';

const VIEWS = {
  'the card': (imageUrl) => h(RecipeCard, { recipe: recipe(imageUrl), onOpen: noop, onToggleFavorite: noop }),
  'the recipe window': (imageUrl) =>
    h(RecipeDetailIntro, { recipe: recipe(imageUrl), servings: 2, setServings: noop, onRate: noop }),
};
const photo = () => document.querySelector('img');
const photoAddress = () => photo()?.getAttribute('src') ?? null;

for (const [name, view] of Object.entries(VIEWS)) {
  test(`${name} looks as it does without a photo once the photo fails`, () => {
    const { container, unmount } = render(view(undefined));
    const withoutPhoto = container.innerHTML;
    unmount();
    const { container: failed } = render(view(A));
    assert.equal(photoAddress(), A);
    fireEvent.error(photo());
    assert.equal(failed.innerHTML, withoutPhoto);
  });

  test(`${name} tries again when the link changes, also back to one that failed`, () => {
    const { rerender } = render(view(A));
    fireEvent.error(photo());
    rerender(view(A));
    assert.equal(photoAddress(), null, 'the same link is not tried on every render');
    rerender(view(B));
    assert.equal(photoAddress(), B);
    rerender(view(A));
    assert.equal(photoAddress(), A);
  });

  test(`${name} uses a new image for a new link, so a late failure of the old one hides nothing`, () => {
    const { rerender } = render(view(A));
    const old = photo();
    rerender(view(B));
    fireEvent.error(old);
    assert.equal(photoAddress(), B);
  });
}
