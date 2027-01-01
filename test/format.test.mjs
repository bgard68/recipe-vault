// Runs the frontend's pure modules directly with Node's built-in test runner and TypeScript
// type stripping (Node 22.18+), so no test framework is needed: npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  droppedLinksNote,
  httpLinkError,
  makeId,
  parseIngredientLine,
  safeExternalUrl,
  withoutHttpLinks,
} from '../src/utils/format.ts';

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

test('a recipe saved as new loses only its http links, and says how many', () => {
  const both = withoutHttpLinks({ title: 'A', imageUrl: ' HTTP://example.com/a.jpg ', sourceUrl: 'http://example.com/a' });
  assert.deepEqual(both, { recipe: { title: 'A' }, dropped: 2 });

  const kept = { title: 'B', imageUrl: 'https://example.com/b.jpg', sourceUrl: '' };
  assert.deepEqual(withoutHttpLinks(kept), { recipe: kept, dropped: 0 });

  // Hosts the browser's URL parser rejects but the API reads as http are still left out.
  for (const host of ['http://256.1.1.1/a.jpg', 'http://1.2.3.4.5/a.jpg', 'http://999999999999/a']) {
    assert.deepEqual(withoutHttpLinks({ title: 'N', imageUrl: host }), { recipe: { title: 'N' }, dropped: 1 });
  }
  // An array is not a recipe: returned as it is.
  const list = ['http://example.com/a'];
  assert.deepEqual(withoutHttpLinks(list), { recipe: list, dropped: 0 });

  // Values that are not http links are left for the API to judge, not silently removed.
  const odd = { title: 'C', imageUrl: 'javascript:alert(1)', sourceUrl: 42 };
  assert.deepEqual(withoutHttpLinks(odd), { recipe: odd, dropped: 0 });
  assert.deepEqual(withoutHttpLinks(null), { recipe: null, dropped: 0 });
  assert.deepEqual(withoutHttpLinks('text'), { recipe: 'text', dropped: 0 });

  // The input is not changed in place.
  const original = { title: 'D', imageUrl: 'http://example.com/d.jpg' };
  withoutHttpLinks(original);
  assert.equal(original.imageUrl, 'http://example.com/d.jpg');
});

test('the left-out note is empty for none and counts one or more', () => {
  assert.equal(droppedLinksNote(0), '');
  assert.equal(droppedLinksNote(1), ' - 1 http link was left out (links must be https)');
  assert.equal(droppedLinksNote(3), ' - 3 http links were left out (links must be https)');
});

test('where the browser has no randomUUID, an id still comes from its secure random source', (t) => {
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
  t.after(() => delete crypto.randomUUID);
  t.mock.method(Math, 'random', () => assert.fail('Math.random can be guessed'));

  const ids = Array.from({ length: 100 }, () => makeId('recipe'));

  for (const id of ids) assert.match(id, /^recipe-[0-9a-f]{32}$/);
  assert.equal(new Set(ids).size, 100);
});
