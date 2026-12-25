// RecipeDetailModal in a DOM. Stored ingredient ids come from saved or imported data and are
// not guaranteed unique, so the read-only ingredient checklist must not key its rows (or its
// ticks) by them: two rows sharing an id must render, tick and update as two separate rows.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';

// React reports a duplicate key with console.error. Each test records those calls; the real
// console.error is put back afterwards.
const originalError = console.error;
let consoleErrors;
beforeEach(() => {
  consoleErrors = [];
  console.error = (...args) => {
    consoleErrors.push(args.map(String).join(' '));
  };
});
afterEach(() => {
  cleanup();
  console.error = originalError;
});

function recipe(overrides = {}) {
  return {
    id: 'recipe-1',
    userId: 'user-1',
    title: 'Pancakes',
    description: 'Fluffy.',
    category: 'Breakfast',
    difficulty: 'Easy',
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    rating: 3,
    favorite: false,
    tags: ['brunch'],
    ingredients: [
      { id: 'ing-dup', amount: '1', unit: 'cup', item: 'flour' },
      { id: 'ing-dup', amount: '2', unit: 'tbsp', item: 'sugar' },
      { id: 'ing-3', amount: '1', unit: '', item: 'egg' },
    ],
    steps: ['Mix', 'Fry'],
    notes: '',
    imageUrl: '',
    sourceUrl: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const props = (r) => ({
  recipe: r,
  onClose: () => {},
  onEdit: () => {},
  onDuplicate: () => {},
  onDelete: async () => {},
  onToggleFavorite: () => {},
  onRate: () => {},
});

const rows = () => [...document.querySelectorAll('.ingredient-checklist li')];
const rowTexts = () => rows().map((li) => li.textContent.replace(/\s+/g, ' ').trim());
const ticks = () => [...document.querySelectorAll('input[name="ingredientDone"]')].map((i) => i.checked);
const keyWarnings = () => consoleErrors.filter((m) => /same key|unique "key"/i.test(m));

test('ingredients sharing an id render as separate rows without a React key warning', () => {
  render(h(RecipeDetailModal, props(recipe())));
  assert.deepEqual(rowTexts(), ['1 cup flour', '2 tbsp sugar', '1 egg']);
  assert.deepEqual(keyWarnings(), []);
});

test('ticking one of two ingredients that share an id ticks only that row', () => {
  render(h(RecipeDetailModal, props(recipe())));
  fireEvent.click(document.querySelectorAll('input[name="ingredientDone"]')[1]);
  assert.deepEqual(ticks(), [false, true, false]);
});

test('after an update, rows sharing an id show the new ingredients, and ticks stay on their row', () => {
  const { rerender } = render(h(RecipeDetailModal, props(recipe())));
  fireEvent.click(document.querySelectorAll('input[name="ingredientDone"]')[1]);
  // A favorite toggle comes back as a new recipe object with the same ingredients.
  rerender(h(RecipeDetailModal, props(recipe({ favorite: true }))));
  assert.deepEqual(ticks(), [false, true, false], 'the tick stayed on the second row');
  // An edit elsewhere changes the ingredients: the second row of the pair is renamed and a third
  // ingredient with the same id is added.
  rerender(
    h(
      RecipeDetailModal,
      props(
        recipe({
          favorite: true,
          ingredients: [
            { id: 'ing-dup', amount: '1', unit: 'cup', item: 'flour' },
            { id: 'ing-dup', amount: '3', unit: 'tbsp', item: 'brown sugar' },
            { id: 'ing-dup', amount: '', unit: '', item: 'salt' },
            { id: 'ing-3', amount: '1', unit: '', item: 'egg' },
          ],
        })
      )
    )
  );
  assert.deepEqual(rowTexts(), ['1 cup flour', '3 tbsp brown sugar', 'salt', '1 egg']);
  assert.deepEqual(keyWarnings(), []);
});

test('scaling servings scales each row of a shared id on its own', () => {
  render(h(RecipeDetailModal, props(recipe())));
  fireEvent.click(screen.getByRole('button', { name: 'Increase servings' }));
  fireEvent.click(screen.getByRole('button', { name: 'Increase servings' }));
  assert.deepEqual(rowTexts(), ['2 cups flour', '4 tbsp sugar', '2 eggs']);
  fireEvent.click(screen.getByRole('button', { name: 'Reset servings to 2' }));
  assert.deepEqual(rowTexts(), ['1 cup flour', '2 tbsp sugar', '1 egg']);
});

test('the dialog keeps its name, actions and delete confirmation', async () => {
  const deleted = [];
  render(
    h(RecipeDetailModal, {
      ...props(recipe()),
      onDelete: async (r) => {
        deleted.push(r.id);
      },
    })
  );
  assert.ok(screen.getByRole('dialog', { name: 'Pancakes' }));
  for (const name of ['Toggle favorite', 'Print recipe', 'Duplicate recipe', 'Edit recipe', 'Close']) {
    assert.ok(screen.getByRole('button', { name }), `${name} button is there`);
  }
  assert.equal(screen.getAllByRole('button', { name: /^Rate \d stars?$/ }).length, 5);
  fireEvent.click(screen.getByRole('button', { name: 'Delete Recipe' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
  await screen.findByRole('button', { name: 'Confirm Delete' });
  assert.deepEqual(deleted, ['recipe-1']);
});
