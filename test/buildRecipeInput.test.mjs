// The recipe form's submit payload, built from its raw field values. Pins the cleaning rules
// the form applied inline before they moved into buildRecipeInput: npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRecipeInput } from '../src/utils/buildRecipeInput.ts';

const fields = (overrides = {}) => ({
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Medium',
  prepTime: '10',
  cookTime: '20',
  servings: '4',
  rating: 0,
  favorite: false,
  tagsInput: '',
  imageUrl: '',
  sourceUrl: '',
  notes: '',
  ingredients: [],
  steps: [],
  ...overrides,
});

test('text fields are trimmed and a blank URL is sent as empty, which clears it', () => {
  const input = buildRecipeInput(
    fields({
      title: '  Tomato Soup ',
      description: ' rich ',
      notes: ' serve hot ',
      imageUrl: '   ',
      sourceUrl: ' https://example.com/soup ',
    })
  );
  assert.equal(input.title, 'Tomato Soup');
  assert.equal(input.description, 'rich');
  assert.equal(input.notes, 'serve hot');
  // '' (not undefined): JSON drops an undefined field, and the API keeps a field it was not sent.
  assert.equal(input.imageUrl, '');
  assert.ok(Object.hasOwn(JSON.parse(JSON.stringify(input)), 'imageUrl'), 'the cleared link must reach the API');
  assert.equal(input.sourceUrl, 'https://example.com/soup');
});

test('ingredients are trimmed, keep their ids, and rows without an item are dropped', () => {
  const input = buildRecipeInput(
    fields({
      ingredients: [
        { id: 'a', amount: ' 2 ', unit: ' cup ', item: ' flour ' },
        { id: 'b', amount: '1', unit: '', item: '   ' },
      ],
    })
  );
  assert.deepEqual(input.ingredients, [{ id: 'a', amount: '2', unit: 'cup', item: 'flour' }]);
});

test('steps are trimmed and blank steps are dropped', () => {
  const input = buildRecipeInput(fields({ steps: [' Boil. ', '', '  ', 'Serve.'] }));
  assert.deepEqual(input.steps, ['Boil.', 'Serve.']);
});

test('tags are split on commas, lower-cased, de-duplicated and blank ones dropped', () => {
  const input = buildRecipeInput(fields({ tagsInput: 'Quick, quick ,, Vegan , ' }));
  assert.deepEqual(input.tags, ['quick', 'vegan']);
});

test('times clamp to zero or more and servings to one or more; junk falls back', () => {
  const input = buildRecipeInput(fields({ prepTime: '-5', cookTime: 'abc', servings: '0' }));
  assert.equal(input.prepTime, 0);
  assert.equal(input.cookTime, 0);
  assert.equal(input.servings, 1);
  const typed = buildRecipeInput(fields({ prepTime: '15', cookTime: '45', servings: '6' }));
  assert.deepEqual([typed.prepTime, typed.cookTime, typed.servings], [15, 45, 6]);
});

test('category, difficulty, rating and favorite pass through unchanged', () => {
  const input = buildRecipeInput(
    fields({ category: 'Dessert', difficulty: 'Hard', rating: 4, favorite: true })
  );
  assert.deepEqual(
    [input.category, input.difficulty, input.rating, input.favorite],
    ['Dessert', 'Hard', 4, true]
  );
});
