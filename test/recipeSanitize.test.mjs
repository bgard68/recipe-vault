import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeRecipe } from '../src/api/recipeSanitize.ts';

const NOW = '2026-01-02T03:04:05.000Z';
let n = 0;
const ids = { userId: 'u1', recipeId: () => `r${++n}`, ingredientId: () => `i${++n}` };
const sanitize = (value) => sanitizeRecipe(value, ids, NOW);

test('a title-only record gets every field the UI relies on', () => {
  const r = sanitize({ title: ' X ' });
  assert.equal(r.title, 'X');
  assert.equal(r.userId, 'u1');
  assert.match(r.id, /^r\d+$/);
  assert.equal(r.category, 'Dinner');
  assert.equal(r.difficulty, 'Medium');
  assert.deepEqual([r.prepTime, r.cookTime, r.servings, r.rating], [10, 20, 4, 0]);
  assert.equal(r.favorite, false);
  assert.deepEqual([r.tags, r.ingredients, r.steps], [[], [], []]);
  assert.deepEqual([r.description, r.notes], ['', '']);
  assert.deepEqual([r.createdAt, r.updatedAt], [NOW, NOW]);
  assert.equal(r.imageUrl, undefined);
});

test('wrongly typed fields fall back instead of reaching the UI', () => {
  const r = sanitize({
    title: 'A', category: 'Nope', difficulty: 7, tags: 'x', steps: 'stir', ingredients: 'flour',
    prepTime: 'abc', cookTime: 99999, servings: 0, rating: 4.6, favorite: 'yes', description: {},
  });
  assert.equal(r.category, 'Dinner');
  assert.equal(r.difficulty, 'Medium');
  assert.deepEqual([r.tags, r.steps, r.ingredients], [[], [], []]);
  assert.deepEqual([r.prepTime, r.cookTime, r.servings, r.rating], [10, 2880, 1, 5]);
  assert.equal(r.favorite, false);
  assert.equal(r.description, '');
});

test('tags are trimmed, lower-cased, de-duplicated and capped; blank steps dropped', () => {
  const tags = ['Spicy', 'spicy', ' BEANS ', 7, '', ...Array.from({ length: 20 }, (_, i) => `t${i}`)];
  const r = sanitize({ title: 'A', tags, steps: [' Brown. ', '', 3] });
  assert.deepEqual(r.tags.slice(0, 3), ['spicy', 'beans', 't0']);
  assert.equal(r.tags.length, 12);
  assert.deepEqual(r.steps, ['Brown.']);
});

test('ingredients use item, else name; blank ones are dropped and missing ids made', () => {
  const r = sanitize({
    title: 'A',
    ingredients: [{ name: ' flour ', amount: '3', unit: 'cups' }, { item: ' ', name: 'salt' }, { amount: '1' }, null, 'x'],
  });
  assert.deepEqual(r.ingredients.map((i) => i.item), ['flour', 'salt']);
  assert.equal(r.ingredients[0].amount, '3');
  assert.ok(r.ingredients.every((i) => typeof i.id === 'string' && i.id.length > 0));
});

test('a stored record keeps its id and valid timestamps', () => {
  const r = sanitize({ id: 'keep', title: 'A', createdAt: '2025-05-05T00:00:00.000Z', updatedAt: 'garbage' });
  assert.equal(r.id, 'keep');
  assert.equal(r.createdAt, '2025-05-05T00:00:00.000Z');
  assert.equal(r.updatedAt, '2025-05-05T00:00:00.000Z');
});

test('non-objects and untitled records are rejected', () => {
  for (const value of [null, 7, 'x', [], {}, { title: '  ' }, { title: 3 }]) {
    assert.equal(sanitize(value), null);
  }
});
