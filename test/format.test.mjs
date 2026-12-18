// Runs the frontend's pure modules directly with Node's built-in test runner and TypeScript
// type stripping (Node 22.18+), so no test framework is needed: npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseIngredientLine } from '../src/utils/format.ts';

const parse = (line) => {
  const { amount, unit, item } = parseIngredientLine(line, 'id');
  return { amount, unit, item };
};

test('a unit must end at a word boundary, so item names keep their first letters', () => {
  assert.deepEqual(parse('2 large eggs'), { amount: '2', unit: 'large', item: 'eggs' });
  assert.deepEqual(parse('2 lbs flour'), { amount: '2', unit: 'lbs', item: 'flour' });
  assert.deepEqual(parse('3 garlic cloves'), { amount: '3', unit: '', item: 'garlic cloves' });
  assert.deepEqual(parse('1 lemon'), { amount: '1', unit: '', item: 'lemon' });
  assert.deepEqual(parse('2 l water'), { amount: '2', unit: 'l', item: 'water' });
});

test('amounts, units and plain lines still parse as before', () => {
  assert.deepEqual(parse('2 cups flour'), { amount: '2', unit: 'cups', item: 'flour' });
  assert.deepEqual(parse('1 1/2 tsp salt'), { amount: '1 1/2', unit: 'tsp', item: 'salt' });
  assert.deepEqual(parse('0.5 kg rice'), { amount: '0.5', unit: 'kg', item: 'rice' });
  assert.deepEqual(parse('salt to taste'), { amount: '', unit: '', item: 'salt to taste' });
});
