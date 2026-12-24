// What the recipe window tells a screen reader about states that sighted users see: a favorite, a
// ticked step, and the servings after they change.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';

afterEach(cleanup);

const nothing = () => {};
const RECIPE = {
  id: 'r1', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy', prepTime: 5, cookTime: 10,
  servings: 2, rating: 0, favorite: false, tags: [], ingredients: [{ id: 'i', amount: '1', unit: 'cup', item: 'stock' }],
  steps: ['Chop', 'Boil'], notes: '', imageUrl: '', sourceUrl: '',
};
const recipeWindow = (recipe) =>
  h(RecipeDetailModal, { recipe, onClose: nothing, onEdit: nothing, onDuplicate: nothing, onDelete: async () => {}, onToggleFavorite: nothing, onRate: nothing });
const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

test('the heart button says whether the recipe is a favorite', () => {
  const { rerender } = render(recipeWindow(RECIPE));
  assert.equal(pressed('Toggle favorite'), 'false');
  rerender(recipeWindow({ ...RECIPE, favorite: true }));
  assert.equal(pressed('Toggle favorite'), 'true');
});

test('a step says whether it is ticked', () => {
  render(recipeWindow(RECIPE));
  assert.deepEqual([pressed(/Chop/), pressed(/Boil/)], ['false', 'false']);
  fireEvent.click(screen.getByRole('button', { name: /Boil/ }));
  assert.deepEqual([pressed(/Chop/), pressed(/Boil/)], ['false', 'true']);
  fireEvent.click(screen.getByRole('button', { name: /Boil/ }));
  assert.equal(pressed(/Boil/), 'false');
});

test('Reset, which goes away when it is pressed, leaves focus on the heading beside it', () => {
  render(recipeWindow(RECIPE));
  fireEvent.click(screen.getByRole('button', { name: 'Increase servings' }));
  const reset = screen.getByRole('button', { name: 'Reset servings to 2' });
  reset.focus();
  fireEvent.click(reset);
  assert.equal(reset.isConnected, false);
  assert.equal(document.activeElement?.textContent, 'Ingredients');
  // A browser focuses a heading only with this; the DOM here does without.
  assert.equal(document.activeElement.getAttribute('tabindex'), '-1');
});

test('new servings are announced, also when they are reset', () => {
  render(recipeWindow(RECIPE));
  const announced = document.querySelector('.scaler-controls [aria-live="polite"]');
  assert.equal(announced?.textContent, '2');
  fireEvent.click(screen.getByRole('button', { name: 'Increase servings' }));
  assert.equal(announced.textContent, '3');
  fireEvent.click(screen.getByRole('button', { name: 'Reset servings to 2' }));
  assert.equal(announced.textContent, '2');
  assert.equal(announced.isConnected, true, 'the same element, or nothing would be read out');
});
