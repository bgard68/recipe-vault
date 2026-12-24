// The recipe form's "Quick paste list": each line becomes a row whose amount is whole, or stays in
// the item as it was written. A row holding half an amount would be scaled to a wrong one.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { IngredientEditor } from '../src/components/IngredientEditor.tsx';
import { scaleIngredient } from '../src/utils/scaleIngredient.ts';

afterEach(cleanup);

function Editor() {
  const [ingredients, setIngredients] = useState([]);
  return h(IngredientEditor, { ingredients, setIngredients });
}

/** The rows the form shows after pasting the text, as [amount, unit, item]. */
function paste(text) {
  render(h(Editor));
  fireEvent.click(screen.getByRole('button', { name: 'Quick paste list' }));
  fireEvent.change(screen.getByLabelText(/one per line/), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Add to ingredients' }));
  const values = (label) => screen.getAllByLabelText(label).map((input) => input.value);
  const [amounts, units, items] = [values('Quantity'), values('Unit'), values('Ingredient')];
  return amounts.map((amount, i) => [amount, units[i], items[i]]);
}

test('ranges, fraction characters and numbers that are not amounts', () => {
  const lines = [
    ['2-3 cloves garlic', ['2-3', 'cloves', 'garlic'], '4-6'],
    ['1 to 2 tbsp oil', ['1-2', 'tbsp', 'oil'], '2-4'],
    ['1\u00BD cups flour', ['1 1/2', 'cups', 'flour'], '3'],
    ['1-inch piece ginger', ['', '', '1-inch piece ginger'], ''],
    ['2% milk', ['', '', '2% milk'], ''],
  ];
  const rows = paste(lines.map(([line]) => line).join('\n'));
  assert.deepEqual(rows, lines.map(([, row]) => row));
  const doubled = rows.map(([amount, unit, item]) => scaleIngredient({ amount, unit, item }, 2).amount);
  assert.deepEqual(doubled, lines.map(([, , amount]) => amount));
});

test('ordinary lines are read as before, tabs and blank lines included', () => {
  assert.deepEqual(paste('2 tbsp olive oil\r\n\r\n1/2 cup grated parmesan\n  3 cloves garlic, minced \n2\tcups\tflour\n1\u00A0lb beef\n4 eggs\nSalt'), [
    ['2', 'tbsp', 'olive oil'], ['1/2', 'cup', 'grated parmesan'], ['3', 'cloves', 'garlic, minced'], ['2', 'cups', 'flour'], ['1', 'lb', 'beef'], ['4', '', 'eggs'],
    ['', '', 'Salt'],
  ]);
});

test('bullets and check boxes are taken off, so the amounts are read', () => {
  assert.deepEqual(paste('- 1 onion\n* 2 cups flour\n\u2022 3 eggs\n\u20221 lime\n\u2013 1/2 cup milk\n[ ] 2 tbsp oil\n[x] 1 lemon\n\u25A2\t\u00BD cup rice\n- salt\n-\n'), [
    ['1', '', 'onion'], ['2', 'cups', 'flour'], ['3', '', 'eggs'], ['1', '', 'lime'], ['1/2', 'cup', 'milk'], ['2', 'tbsp', 'oil'], ['1', '', 'lemon'],
    ['1/2', 'cup', 'rice'], ['', '', 'salt'],
  ]);
});

test('a check box after a bullet is taken off with it', () => {
  assert.deepEqual(paste('- [ ] 1 onion\n* [x] 2 cups flour\n- [ ]\n- [optional] salt\n- - 3 eggs'), [
    ['1', '', 'onion'], ['2', 'cups', 'flour'], ['', '', '[optional] salt'], ['', '', '- 3 eggs'],
  ]);
});

test('a first character that belongs to the ingredient stays', () => {
  assert.deepEqual(paste('1/2 cup sugar\n\u00BD cup cream\n-1 onion\n+2 eggs\n\u2013\u00BD cup oil\n(optional) parsley\n7up'), [
    ['1/2', 'cup', 'sugar'], ['1/2', 'cup', 'cream'], ['', '', '-1 onion'], ['', '', '+2 eggs'], ['', '', '\u20131/2 cup oil'],
    ['', '', '(optional) parsley'], ['', '', '7up'],
  ]);
});
