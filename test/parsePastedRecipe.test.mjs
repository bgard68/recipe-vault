// Reading a pasted recipe: the three formats, and the API's limits. The recipes are made up for
// these tests. Hostile input is in parsePastedRecipeHostile.test.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';
import { MAX_SAVE_BYTES, RECIPE_LIMITS } from '../src/utils/pastedLimits.ts';
import { RECIPE_CATEGORIES, RECIPE_DIFFICULTIES } from '../src/types/recipe.ts';

const cs = (path) => readFileSync(new URL(`../server/src/${path}`, import.meta.url), 'utf8');

/** The draft and warnings, with ingredients as [amount, unit, item]. */
function read(input) {
  const result = parsePastedRecipe(typeof input === 'string' ? input : JSON.stringify(input));
  assert.equal(result.ok, true, result.message);
  const { ingredients, ...draft } = result.draft;
  return { draft, rows: ingredients?.map((i) => [i.amount, i.unit, i.item]), warnings: result.warnings };
}

const recipe = (fields) => ({
  '@context': 'https://schema.org',
  '@type': 'Recipe',
  name: 'Moonlight Barley Bowl',
  recipeIngredient: ['1 cup pearl barley'],
  recipeInstructions: ['Simmer the barley.'],
  ...fields,
});

test('the limits are the ones in RecipeRules.cs and RecipeEndpoints.cs', () => {
  const rules = cs('RecipeVault.Domain/Recipes/RecipeRules.cs');
  const found = {};
  for (const [, name, value] of rules.matchAll(/public const int (Max\w+) = ([\d* ]+);/g)) {
    found[name] = value.split('*').reduce((product, factor) => product * Number(factor), 1);
  }
  for (const [, name, min, max] of rules.matchAll(/NumberRange (\w+) = new\(Default: \d+, Min: (\d+), Max: (\d+)\)/g)) {
    if (name !== 'Rating') found[name] = { min: Number(min), max: Number(max) };
  }
  assert.deepEqual(found, { ...RECIPE_LIMITS });

  const names = (set) => [...new RegExp(`> ${set} = new HashSet[^{]+\\{([^}]+)\\}`).exec(rules)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(names('Categories'), RECIPE_CATEGORIES);
  assert.deepEqual(names('Difficulties'), RECIPE_DIFFICULTIES);

  const body = /MaxRecipeBodyBytes = (\d+) \* (\d+);/.exec(cs('RecipeVault.WebApi/Endpoints/RecipeEndpoints.cs'));
  assert.equal(Number(body[1]) * Number(body[2]), MAX_SAVE_BYTES);
});

test('JSON-LD: a full recipe', () => {
  const { draft, rows, warnings } = read(
    recipe({
      description: 'A warm bowl for late evenings.',
      prepTime: 'PT15M',
      cookTime: 'PT1H30M',
      recipeYield: ['4', '4 bowls'],
      recipeCategory: 'Main Course',
      difficulty: 'easy',
      keywords: 'Barley, Vegan,barley , one pot',
      image: { '@type': 'ImageObject', url: 'https://img.example.com/bowl.jpg?w=1&amp;h=2' },
      url: 'https://example.com/bowl',
      recipeIngredient: ['1 cup pearl barley', '1\u00BD tablespoons olive oil', 'Salt &amp; pepper'],
      recipeInstructions: [
        { '@type': 'HowToStep', text: 'Rinse the barley.' },
        {
          '@type': 'HowToSection',
          name: 'Finish',
          itemListElement: [
            { '@type': 'HowToStep', text: '<p>Simmer for <b>an hour</b>.</p>' },
            { '@type': 'HowToStep', itemListElement: [{ '@type': 'HowToDirection', text: 'Serve.' }] },
          ],
        },
      ],
      aggregateRating: { ratingValue: 5 },
      review: [{ reviewBody: 'Loved it' }],
    })
  );
  assert.deepEqual(draft, {
    title: 'Moonlight Barley Bowl',
    description: 'A warm bowl for late evenings.',
    steps: ['Rinse the barley.', 'Simmer for an hour.', 'Serve.'],
    prepTime: 15,
    cookTime: 90,
    servings: 4,
    tags: ['barley', 'vegan', 'one pot'],
    category: 'Dinner',
    difficulty: 'Easy',
    imageUrl: 'https://img.example.com/bowl.jpg?w=1&h=2',
    sourceUrl: 'https://example.com/bowl',
  });
  assert.deepEqual(rows, [
    ['1', 'cup', 'pearl barley'],
    ['1 1/2', 'tbsp', 'olive oil'],
    ['', '', 'Salt & pepper'],
  ]);
  assert.deepEqual(warnings, ['1 group heading was left out.']);
});

test('JSON-LD: arrays, @graph, type lists and the older ingredients name', () => {
  const variants = [
    [{ '@type': 'WebSite' }, recipe({})],
    { '@graph': [{ '@type': 'WebPage' }, recipe({ '@type': ['Thing', 'Recipe'] })] },
    { '@type': 'WebPage', mainEntity: recipe({ '@type': 'https://schema.org/Recipe' }) },
    recipe({ recipeIngredient: undefined, ingredients: ['1 cup pearl barley'] }),
  ];
  for (const variant of variants) {
    const { draft, rows } = read(variant);
    assert.equal(draft.title, 'Moonlight Barley Bowl');
    assert.deepEqual(rows, [['1', 'cup', 'pearl barley']]);
  }
});

test('JSON-LD: instructions as one text, as HTML and as strings', () => {
  const steps = (recipeInstructions) => read(recipe({ recipeInstructions })).draft.steps;
  assert.deepEqual(steps('Chop.\nFry.\r\nServe.'), ['Chop.', 'Fry.', 'Serve.']);
  assert.deepEqual(steps('<ol><li>Chop\nfinely.</li><li>Fry.</li></ol>'), ['Chop finely.', 'Fry.']);
  assert.deepEqual(steps('&lt;p&gt;Chop.&lt;/p&gt;&lt;p&gt;Fry.&lt;/p&gt;'), ['Chop.', 'Fry.']);
  assert.deepEqual(steps(['1. Chop.', 'Step 2: Fry.']), ['Chop.', 'Fry.']);
});

test('JSON-LD: durations, yields, keywords, images and links in their other forms', () => {
  const draft = (fields) => read(recipe(fields)).draft;
  assert.equal(draft({ cookTime: 'P0Y0M0DT0H35M0.000S' }).cookTime, 35);
  assert.equal(draft({ cookTime: 'P1DT2H' }).cookTime, 1560);
  assert.equal(draft({ cookTime: '1 hour 20 minutes' }).cookTime, 80);
  assert.equal(draft({ cookTime: 'P' }).cookTime, undefined);
  assert.equal(draft({ cookTime: 'soon' }).cookTime, undefined);
  assert.equal(draft({ prepTime: 'PT10M', totalTime: 'PT45M' }).cookTime, 35);
  assert.equal(draft({ cookTime: 'PT30M', totalTime: 'PT45M' }).prepTime, 15);
  assert.equal(draft({ recipeYield: 6 }).servings, 6);
  assert.equal(draft({ recipeYield: 'Serves 4-6' }).servings, 4);
  assert.equal(draft({ recipeYield: '2 dozen cookies' }).servings, 24);
  assert.equal(draft({ recipeYield: 0 }).servings, undefined);
  assert.deepEqual(draft({ keywords: ['Soup', 'quick'] }).tags, ['soup', 'quick']);
  assert.equal(draft({ image: 'https://example.com/a.jpg' }).imageUrl, 'https://example.com/a.jpg');
  assert.equal(draft({ image: ['/a.jpg', 'https://example.com/b.jpg'] }).imageUrl, 'https://example.com/b.jpg');
  assert.equal(draft({ mainEntityOfPage: { '@id': 'https://example.com/r' } }).sourceUrl, 'https://example.com/r');
  assert.equal(draft({ mainEntityOfPage: 'https://example.com/r' }).sourceUrl, 'https://example.com/r');

  const onlyTotal = read(recipe({ totalTime: 'PT45M' }));
  assert.deepEqual([onlyTotal.draft.prepTime, onlyTotal.draft.cookTime], [0, 45]);
  assert.deepEqual(onlyTotal.warnings, ['Only a total time was found, so it was used as the cook time.']);
});

test('JSON-LD: the other types schema.org allows for yield, ingredients, steps and durations', () => {
  const { draft, rows } = read(recipe({
    recipeYield: { '@type': 'QuantitativeValue', value: 6, unitText: 'bowls' },
    recipeIngredient: {
      '@type': 'ItemList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, item: { '@type': 'PropertyValue', name: 'flour', value: 2, unitText: 'cups' } },
        'a pinch of salt',
      ],
    },
    recipeInstructions: {
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ListItem', position: 1, item: { '@type': 'HowToStep', text: 'Mix.' } }, 'Bake.'],
    },
    prepTime: 'PT0,5H',
    cookTime: 'PT0.25H',
  }));
  assert.deepEqual(rows, [['2', 'cups', 'flour'], ['', '', 'a pinch of salt']]);
  assert.deepEqual(draft, { title: 'Moonlight Barley Bowl', steps: ['Mix.', 'Bake.'], prepTime: 30, cookTime: 15, servings: 6 });
  // A week is over the limit, so it shows as the most a recipe can have.
  assert.equal(read(recipe({ cookTime: 'P1W' })).draft.cookTime, 2880);
});

test('HTML source: reads the JSON-LD blocks, past broken ones and raw line breaks in strings', () => {
  const html = `<!DOCTYPE html><html><head>
    <script>var x = "<p>not this</p>";</script>
    <script type="application/ld+json">{ broken</script>
    <SCRIPT class="seo" type='application/ld+json'>${JSON.stringify(recipe({ recipeInstructions: 'Mix.~Bake.' })).replace('~', '\n')}</SCRIPT>
    </head><body><h1>Other text</h1></body></html>`;
  const { draft } = read(html);
  assert.equal(draft.title, 'Moonlight Barley Bowl');
  assert.deepEqual(draft.steps, ['Mix. Bake.']);
});

test('several recipes: the first with content is read, and the user is told', () => {
  const { draft, warnings } = read([{ '@type': 'Recipe', name: 'Teaser' }, recipe({}), recipe({ name: 'Third' })]);
  assert.equal(draft.title, 'Moonlight Barley Bowl');
  assert.deepEqual(warnings, ['More than one recipe was found; only one was read.']);
});

test('plain text: a copied page', () => {
  const { draft, rows, warnings } = read(`
Jump to Recipe
Copper Pot Lentils

A weeknight stew that tastes better the next day.

Prep Time: 10 minutes
Cook Time
1 hr 5 mins
Serves 4 to 6
Difficulty: Easy
Course: Dinner
Tags: lentils, #cheap

Ingredients
For the base:
\u2022 2 tablespoons olive oil
- 1\u00BD cups brown lentils
\u25A2 1/2 cup water
* 2\u20133 cloves of garlic
Salt, to taste
2% milk, a splash

Instructions
1. Warm the oil.
Keep the heat low.
2) Add the lentils. Cook 20 minutes until soft.
Step 3
Serve hot.
Note: skim the foam.

Notes
Keeps for three days.
Freezes well.

Nutrition
Calories: 300

12 Comments
I made this and it was great
https://spam.example.com/buy
`);
  assert.deepEqual(draft, {
    title: 'Copper Pot Lentils',
    description: 'A weeknight stew that tastes better the next day.',
    notes: 'skim the foam.\nKeeps for three days.\nFreezes well.',
    steps: ['Warm the oil. Keep the heat low.', 'Add the lentils. Cook 20 minutes until soft.', 'Serve hot.'],
    prepTime: 10,
    cookTime: 65,
    servings: 4,
    tags: ['lentils', 'cheap'],
    category: 'Dinner',
    difficulty: 'Easy',
  });
  assert.deepEqual(rows, [
    ['2', 'tbsp', 'olive oil'],
    ['1 1/2', 'cups', 'brown lentils'],
    ['1/2', 'cup', 'water'],
    ['2-3', 'cloves', 'garlic'],
    ['', '', 'Salt, to taste'],
    ['', '', '2% milk, a splash'],
  ]);
  assert.deepEqual(warnings, ['1 group heading was left out.']);
});

test('plain text: labels on one line, other heading names, markdown and HTML fragments', () => {
  const a = read('# Tin Roof Flatbread\nPrep: 5 min | Cook: 10 min | Serves 2\nSource: https://example.com/flat\n**What you need:**\n200 g flour\n**Method:** Mix.\nBake.');
  assert.deepEqual(a.draft, {
    title: 'Tin Roof Flatbread', steps: ['Mix.', 'Bake.'], prepTime: 5, cookTime: 10, servings: 2, sourceUrl: 'https://example.com/flat',
  });
  assert.deepEqual(a.rows, [['200', 'g', 'flour']]);

  const b = read('<h2>Flatbread</h2><h3>Ingredients</h3><ul><li>200g flour</li><li>1 egg</li></ul><h3>Directions</h3><p>Mix.</p>');
  assert.deepEqual(b.draft, { title: 'Flatbread', steps: ['Mix.'] });
  assert.deepEqual(b.rows, [['200', 'g', 'flour'], ['1', '', 'egg']]);
});

test("plain text: the author's story is left out", () => {
  const { draft, warnings } = read(
    'Flatbread\nIt all began one summer by the lake.\nMy aunt had a stove that never worked.\nIngredients\n1 egg\nMethod\nFry it.'
  );
  assert.equal(draft.description, undefined);
  assert.deepEqual(warnings, ['A long description was left out.']);
  const long = read(recipe({ description: 'word '.repeat(150) }));
  assert.equal(long.draft.description, undefined);
  assert.deepEqual(long.warnings, ['A long description was left out.']);
});

test('ingredient amounts', () => {
  const row = (line) => read(recipe({ recipeIngredient: [line] })).rows[0];
  const cases = {
    '\u00BD cup milk': ['1/2', 'cup', 'milk'],
    '1 \u00BD cups milk': ['1 1/2', 'cups', 'milk'],
    '1\u20442 cup milk': ['1/2', 'cup', 'milk'],
    '1-1/2 cups milk': ['1 1/2', 'cups', 'milk'],
    '1.5 Tbsp. oil': ['1.5', 'tbsp', 'oil'],
    '1 to 2 pounds beef': ['1-2', 'lb', 'beef'],
    '\u00BD - \u00BE cup oil': ['1/2-3/4', 'cup', 'oil'],
    '1 (14 oz) can beans': ['1', '', '(14 oz) can beans'],
    '1 12-inch tortilla': ['1', '', '12-inch tortilla'],
    '12-inch tortilla': ['', '', '12-inch tortilla'],
    '2 large eggs': ['2', 'large', 'eggs'],
    '7up': ['', '', '7up'],
    '1 cup': ['', '', '1 cup'],
    '1/0 cup air': ['', '', '1/0 cup air'],
    'a pinch of salt': ['', '', 'a pinch of salt'],
  };
  for (const [line, expected] of Object.entries(cases)) assert.deepEqual(row(line), expected, line);
});

test('category only by a clear word, difficulty only when stated, never rating or favorite', () => {
  const draft = (fields) => read(recipe(fields)).draft;
  assert.equal(draft({ recipeCategory: 'Side Dish' }).category, 'Side');
  assert.equal(draft({ recipeCategory: ['Dinner', 'Main Course'] }).category, 'Dinner');
  for (const unclear of ['Lunch, Dinner', 'Appetizer', 'constructor', 'Sidecar']) {
    assert.equal(draft({ recipeCategory: unclear }).category, undefined, unclear);
  }
  assert.equal(draft({ difficulty: 'Not that hard' }).difficulty, undefined);
  const plain = draft({ rating: 5, favorite: true, aggregateRating: { ratingValue: 5 } });
  for (const field of ['rating', 'favorite', 'category', 'difficulty']) assert.equal(field in plain, false, field);
});

test('messages when nothing can be read', () => {
  const message = (input) => {
    const result = parsePastedRecipe(input);
    assert.equal(result.ok, false);
    return result.message;
  };
  const noContent = 'No ingredients or steps were found. Paste the recipe with its headings, such as Ingredients and Instructions.';
  assert.equal(message(' \n '), 'Paste a recipe first.');
  assert.equal(message(undefined), 'Paste a recipe first.');
  assert.equal(message('just some words'), noContent);
  assert.equal(message('{"@type":"Recipe","name":"Teaser"}'), noContent);
  assert.equal(message('{"@type": "Recipe", '), "That looks like recipe data, but it is broken and could not be read. Copy the recipe's text from the page instead.");
  assert.equal(message('{"@type":"Person"}'), "No recipe was found in that data. Copy the recipe's text from the page instead.");
  assert.equal(message('<!doctype html><p>Hi</p>'), "No recipe data was found in that page source. Copy the recipe's text from the page instead.");
});

test('missing parts are named', () => {
  assert.deepEqual(read({ '@type': 'Recipe', recipeIngredient: ['1 egg'] }).warnings, ['No title was found.', 'No steps were found.']);
  assert.deepEqual(read({ '@type': 'Recipe', name: 'X', recipeInstructions: 'Mix.' }).warnings, ['No ingredients were found.']);
});

test('every limit: at the limit nothing changes, one over is shortened or left out with a warning', () => {
  const L = RECIPE_LIMITS;
  const at = read(recipe({
    name: 'n'.repeat(L.MaxTitleLength),
    recipeIngredient: Array(L.MaxIngredients).fill('i'.repeat(L.MaxIngredientFieldLength)),
    recipeInstructions: Array(L.MaxSteps).fill('s'),
    keywords: Array.from({ length: L.MaxTags }, (_, i) => String(i).padEnd(L.MaxTagLength, 'k')),
    prepTime: 'PT24H', cookTime: 'PT48H', recipeYield: 100,
  }));
  assert.deepEqual(at.warnings, ['This recipe is too large to save as it is; shorten its notes or steps first.']);
  assert.equal(at.rows.length, L.MaxIngredients);
  assert.equal(at.draft.tags.length, L.MaxTags);

  const over = read(recipe({
    name: 'n'.repeat(L.MaxTitleLength + 1),
    recipeIngredient: ['i'.repeat(L.MaxIngredientFieldLength + 1), ...Array(L.MaxIngredients).fill('1 egg')],
    recipeInstructions: ['s'.repeat(L.MaxStepLength + 1), ...Array(L.MaxSteps).fill('s')],
    keywords: [...Array.from({ length: L.MaxTags + 1 }, (_, i) => `k${i}`), 'k'.repeat(L.MaxTagLength + 1)],
    prepTime: 'PT24H1M', cookTime: 'PT49H', recipeYield: 101,
  }));
  assert.deepEqual(over.warnings, [
    'The title was shortened to 200 characters.',
    'Only the first 200 ingredients were kept.',
    '1 long ingredient was shortened to 300 characters.',
    'Only the first 100 steps were kept.',
    '1 long step was shortened to 2000 characters.',
    'A time was longer than a recipe can have and was shortened.',
    'The servings were lowered to 100, the most a recipe can have.',
    'Some tags were left out: a recipe can have 12, of up to 50 characters each.',
  ]);
  assert.deepEqual(over.draft.tags, Array.from({ length: L.MaxTags }, (_, i) => `k${i}`));
  const longTag = read(recipe({ keywords: ['k'.repeat(L.MaxTagLength + 1), 'soup'] }));
  assert.deepEqual(longTag.draft.tags, ['soup']);
  assert.equal(longTag.warnings.length, 1);
  assert.equal(over.draft.title.length, L.MaxTitleLength);
  assert.equal(over.rows.length, L.MaxIngredients);
  assert.equal(over.rows[0][2].length, L.MaxIngredientFieldLength);
  assert.equal(over.draft.steps.length, L.MaxSteps);
  assert.equal(over.draft.steps[0].length, L.MaxStepLength);
  assert.deepEqual([over.draft.prepTime, over.draft.cookTime, over.draft.servings], [1440, 2880, 100]);

  const notes = read(`Bread\nIngredients\n1 egg\nMethod\nMix.\nNotes\n${'n'.repeat(L.MaxNotesLength + 1)}`);
  assert.equal(notes.draft.notes.length, L.MaxNotesLength);
  assert.deepEqual(notes.warnings, [
    'The notes were shortened to 102400 characters.',
    'This recipe is too large to save as it is; shorten its notes or steps first.',
  ]);
});

test('shortening never cuts an emoji in half', () => {
  const { draft } = read(recipe({ name: `${'n'.repeat(199)}\u{1F35C}tail` }));
  assert.equal(draft.title, 'n'.repeat(199));
});
