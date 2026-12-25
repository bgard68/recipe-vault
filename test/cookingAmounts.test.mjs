// Scaled amounts as the recipe window and a shared page show them: what a cook can measure, with
// 'about' when that is noticeably off, and never nothing. The shopping list keeps the exact amounts.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { IngredientChecklist } from '../src/components/IngredientChecklist.tsx';
import { makeId } from '../src/utils/format.ts';
import { ingredientForCooking } from '../src/utils/cookingAmounts.ts';
import { addRecipesToList } from '../src/utils/shoppingList.ts';
import { readTotal } from '../src/utils/shoppingUnits.ts';

afterEach(cleanup);

/** A row written for `from` servings as the window shows it for `to`. */
function rowsAt(from, to, ...rows) {
  const ingredients = rows.map(([amount, unit, item], i) => ({ id: String(i), amount, unit, item }));
  render(h(IngredientChecklist, { recipeId: 'r', ingredients, recipeServings: from, servings: to, onResetServings: () => {} }));
  const texts = [...document.querySelectorAll('.ingredient-checklist li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
  cleanup();
  return texts;
}

test('16 servings to 5 gives amounts that can be measured', () => {
  assert.deepEqual(
    rowsAt(
      16, 5,
      ['1/2', 'cup', 'sugar'], ['2', '', 'large eggs'], ['1/3', 'cup', 'oil'], ['3/4', 'cup', 'cocoa'], ['2', 'cups', 'flour'], ['1/4', 'tsp', 'salt'],
      ['250', 'g', 'butter'], ['1', 'kg', 'potatoes'], ['1', 'lb', 'beef'], ['1', 'cup', '(240 ml) milk'], ['8', 'oz', '(about 225 g) cheese'],
      ['1-2', 'cups', 'stock'], ['2-3', 'cloves', 'garlic']
    ),
    [
      '2 1/2 tbsp sugar', 'about 2/3 large eggs', '1 tbsp + 2 tsp oil', 'about 1/4 cup cocoa', '1/2 cup + 2 tbsp flour', 'less than 1/8 tsp salt',
      '78 g butter', '313 g potatoes', '5 oz beef', '5 tbsp (75 ml) milk', '2 1/2 oz (about 70 g) cheese',
      '5-10 tbsp stock', 'about 2/3-1 cloves garlic',
    ]
  );
});

test('an amount that can be measured keeps its unit as it was written', () => {
  assert.deepEqual(
    rowsAt(2, 3, ['1', 'Tablespoon', 'oil'], ['1', 'cup', 'milk'], ['1/4', 'tsp', 'salt'], ['1', 'kg', 'flour'], ['2-3', 'cups', 'stock'], ['1', '(14 oz) can', 'beans']),
    ['1 1/2 Tablespoon oil', '1 1/2 cups milk', '3/8 tsp salt', '1 1/2 kg flour', '3-4 1/2 cups stock', '1 1/2 (14 oz) cans beans']
  );
  // At the recipe's own servings nothing is touched, however odd.
  assert.deepEqual(rowsAt(4, 4, ['0.156', 'cup', 'sugar'], ['5/8', '', 'eggs']), ['0.156 cup sugar', '5/8 eggs']);
});

test('an amount scaled into another unit with the same number is not said to be unscaled', () => {
  assert.deepEqual(rowsAt(6, 2, ['1', 'tbsp', 'butter, plus 1 tsp for the pan']), ['1 tsp butter, plus 1 tsp for the pan (other amounts not scaled)']);
  assert.deepEqual(rowsAt(16, 1, ['1', 'cup', 'oil, plus 1 tsp for the pan'], ['1', 'lb', 'butter, plus 1 tsp for the pan']), [
    '1 tbsp oil, plus 1 tsp for the pan (other amounts not scaled)', '1 oz butter, plus 1 tsp for the pan (other amounts not scaled)',
  ]);
  assert.deepEqual(rowsAt(6, 2, ['', '', '1 cup plus 2 tbsp flour']), ['1 cup plus 2 tbsp flour (not scaled)']);
});

test('a range of weights is in ounces only up to a pound', () => {
  assert.deepEqual(rowsAt(6, 5, ['1-2', 'lbs', 'beef'], ['1 to 1 1/2', 'lb', 'fish']), ['13 1/3 oz-1 2/3 lbs beef', '13 1/3 oz to 1 1/4 lb fish']);
  assert.deepEqual(rowsAt(16, 5, ['1-2', 'lbs', 'beef']), ['5-10 oz beef']);
  // Alone, the upper end would be 3/4 lb.
  assert.deepEqual(rowsAt(8, 3, ['1-2', 'lbs', 'beef']), ['6-12 oz beef']);
  assert.deepEqual(rowsAt(2, 1, ['1-2', 'lbs', 'beef']), ['1/2-1 lbs beef']);
});

test('at any servings, what is shown is near the true amount or says that it is not, and is never zero', () => {
  const amounts = ['1/8', '1/4', '1/3', '1/2', '2/3', '3/4', '1', '1 1/2', '2', '2 1/4', '3', '5', '14', '100', '250'];
  const wrong = [];
  for (const unit of ['cup', 'tbsp', 'tsp', 'lb', 'oz', 'g', 'kg', 'ml', 'l', '', 'cloves']) {
    for (let from = 1; from <= 16; from++) {
      for (let to = 1; to <= 24; to++) {
        if (from === to) continue;
        for (const amount of amounts) {
          const exact = readTotal(amount, unit).total * (to / from);
          const shown = ingredientForCooking({ amount, unit, item: 'x' }, to / from);
          const [, remark, text] = /^(about |less than )?(.*)$/.exec(shown.amount);
          // In the first unit's smallest one: '1 tbsp + 2 tsp' and '5 tsp' both read as 5.
          const read = readTotal(text, shown.unit).total;
          const off = Math.abs(read - exact) / exact;
          const fine = read > 0 && (remark === 'less than ' ? exact < read : off <= (remark ? 0.4 : 0.0201));
          if (!fine || /\d\.\d{3}/.test(text)) wrong.push([amount, unit, `${from}->${to}`, shown.amount, shown.unit, exact]);
        }
      }
    }
  }
  assert.deepEqual(wrong.slice(0, 10), []);
});

test('amounts too large or odd to measure are left as they are', () => {
  const shown = (amount, factor) => ingredientForCooking({ amount, unit: 'cup', item: 'x' }, factor).amount;
  assert.equal(shown('0', 2), '0');
  assert.equal(shown('9'.repeat(400), 2), '9'.repeat(400));
  assert.equal(shown(`1${'0'.repeat(300)}`, 2), '2e+300');
  assert.equal(shown('some', 2), 'some');
});

test('the shopping list still adds up the exact amounts', () => {
  const recipe = (title, amount, unit, item) => ({ id: title, title, ingredients: [{ id: 'i', amount, unit, item }] });
  const list = (...recipes) =>
    addRecipesToList({ items: [] }, recipes.map((r) => ({ recipe: r, factor: 5 / 16 })), makeId()).list.items.map(({ amount, unit }) => [amount, unit]);
  assert.deepEqual(list(recipe('A', '2', '', 'eggs')), [['5/8', '']]);
  // Two of them are 1 1/4, not twice 'about 2/3'.
  assert.deepEqual(list(recipe('A', '2', '', 'eggs'), recipe('B', '2', '', 'eggs')), [['1 1/4', '']]);
});
