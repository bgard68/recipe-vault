// Runs the frontend's pure modules directly with Node's built-in test runner and TypeScript
// type stripping (Node 22.18+), so no test framework is needed: npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { httpLinkError, parseIngredientLine, safeExternalUrl } from '../src/utils/format.ts';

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

test('stored http links still render as links; other schemes do not', () => {
  assert.equal(safeExternalUrl('http://example.com/recipe'), 'http://example.com/recipe');
  assert.equal(safeExternalUrl('https://example.com/recipe'), 'https://example.com/recipe');
  assert.equal(safeExternalUrl('javascript:alert(1)'), undefined);
  assert.equal(safeExternalUrl('not a url'), undefined);
});

test('a new http link gets a message; https, blank and the stored http link do not', () => {
  const message = 'Source URL must start with https:// - http links are not accepted.';
  assert.equal(httpLinkError('Source URL', 'http://example.com/x'), message);
  assert.equal(httpLinkError('Source URL', ' HTTP://example.com/x '), message);
  assert.equal(httpLinkError('Source URL', 'http://example.com/new', 'http://example.com/old'), message);
  assert.equal(httpLinkError('Source URL', 'https://example.com/x'), undefined);
  assert.equal(httpLinkError('Source URL', '   '), undefined);
  assert.equal(httpLinkError('Source URL', 'http://example.com/old', 'http://example.com/old'), undefined);
  assert.equal(httpLinkError('Source URL', 'http://Example.com/old', 'http://example.com/old'), undefined);
  // Not an http link: left to the API, which refuses it with its own message.
  assert.equal(httpLinkError('Source URL', 'not a url'), undefined);
});
