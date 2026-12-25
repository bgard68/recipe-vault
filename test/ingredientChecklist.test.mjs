// The recipe view's ingredient list at other servings: what is scaled, and what the user is told is not.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { IngredientChecklist } from '../src/components/IngredientChecklist.tsx';

afterEach(cleanup);

const ingredients = [
  { id: 'a', amount: '1', unit: 'cup', item: '(240 ml) milk' },
  { id: 'b', amount: '14', unit: 'g', item: 'yeast (1 sachet)' },
  { id: 'c', amount: '', unit: '', item: '1 cup plus 2 tbsp flour' },
  { id: 'd', amount: '3/16', unit: 'tsp', item: 'salt' },
  { id: 'e', amount: '', unit: '', item: 'Pepper, to taste' },
];

function rowsAt(servings) {
  render(h(IngredientChecklist, { recipeId: 'r', ingredients, recipeServings: 2, servings, onResetServings: () => {} }));
  return [...document.querySelectorAll('.ingredient-checklist li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
}

test('doubled, a certain second measure is scaled and any other quantity is said not to be', () => {
  assert.deepEqual(rowsAt(4), [
    '2 cups (480 ml) milk',
    '28 g yeast (1 sachet) (other amounts not scaled)',
    '1 cup plus 2 tbsp flour (not scaled)',
    '3/8 tsp salt',
    'Pepper, to taste',
  ]);
});

test("at the recipe's own servings the rows are as written", () => {
  assert.deepEqual(rowsAt(2), [
    '1 cup (240 ml) milk', '14 g yeast (1 sachet)', '1 cup plus 2 tbsp flour', '3/16 tsp salt', 'Pepper, to taste',
  ]);
});
