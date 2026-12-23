// The web app's copies of the API's limits and defaults, compared with the C# source, so neither
// side can change alone. A recipe's text limits and number ranges (RECIPE_LIMITS) are compared in
// parsePastedRecipe.test.mjs, and the import limits in importPlan.test.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { sanitizeRecipe } from '../src/api/recipeSanitize.ts';
import { sentFieldsMatch } from '../src/api/retriedConflict.ts';
import { readSharedRecipe } from '../src/api/shareApi.ts';
import { KITCHEN_LIMITS } from '../src/types/kitchen.ts';
import { MEAL_PLAN } from '../src/utils/kitchenSanitize.ts';
import { clampServings } from '../src/utils/mealPlan.ts';

const domain = (path) => readFileSync(new URL(`../server/src/RecipeVault.Domain/${path}`, import.meta.url), 'utf8');
const RECIPE_RULES = domain('Recipes/RecipeRules.cs');

/** Every `public const int` of a C# class, by name. One that this cannot read fails the test. */
function constants(source, others = {}) {
  const found = {};
  for (const [, name, value] of source.matchAll(/public const int (\w+) = ([^;]+);/g)) {
    found[name] = value.split('*').reduce((product, part) => {
      const factor = part.trim();
      const number = /^\d+$/.test(factor) ? Number(factor) : others[factor.replace(/^RecipeRules\./, '')];
      assert.ok(Number.isInteger(number), `cannot read ${name} = ${value}`);
      return product * number;
    }, 1);
  }
  return found;
}

/** Every NumberRange of RecipeRules, by name. */
const ranges = Object.fromEntries(
  [...RECIPE_RULES.matchAll(/NumberRange (\w+) = new\(Default: (\d+), Min: (\d+), Max: (\d+)\)/g)].map(
    ([, name, fallback, min, max]) => [name, { fallback: Number(fallback), min: Number(min), max: Number(max) }]
  )
);
const recipe = constants(RECIPE_RULES);
const kitchen = constants(domain('Kitchen/KitchenRules.cs'), recipe);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('KITCHEN_LIMITS are the limits in KitchenRules.cs', () => {
  const { MaxIdLength, ...limits } = kitchen; // The id has its own test below.
  assert.ok(MaxIdLength > 0);
  assert.deepEqual(limits, {
    MaxPlanEntries: KITCHEN_LIMITS.planEntries,
    MaxShoppingItems: KITCHEN_LIMITS.shoppingItems,
    MaxTitleLength: KITCHEN_LIMITS.titleLength,
    MaxItemFieldLength: KITCHEN_LIMITS.itemLength,
    MaxSources: KITCHEN_LIMITS.sources,
  });
  // The API has one limit for the three texts of an item.
  assert.equal(KITCHEN_LIMITS.amountLength, kitchen.MaxItemFieldLength);
  assert.equal(KITCHEN_LIMITS.unitLength, kitchen.MaxItemFieldLength);
});

test('a planned recipe may have the ids and servings that the API accepts, and no others', () => {
  const entry = { id: 'a', date: '2026-12-24', recipeId: 'r', title: 'Soup', servings: 1 };
  const accepts = (fields) => MEAL_PLAN.refusal({ entries: [{ ...entry, ...fields }] }) === null;
  const { min, max } = ranges.Servings;
  assert.deepEqual([min - 1, min, max, max + 1].map((servings) => accepts({ servings })), [false, true, true, false]);
  assert.deepEqual([clampServings(-1e9), clampServings(1e9)], [min, max]);
  for (const field of ['id', 'recipeId']) {
    assert.ok(accepts({ [field]: 'x'.repeat(kitchen.MaxIdLength) }), field);
    assert.ok(!accepts({ [field]: 'x'.repeat(kitchen.MaxIdLength + 1) }), field);
  }
});

test('a recipe kept in the browser gets the defaults and ranges in RecipeRules.cs', () => {
  const read = (fields) => sanitizeRecipe({ title: 'A', ...fields }, { userId: 'u', recipeId: () => 'r', ingredientId: () => 'i' }, '');
  assert.deepEqual(Object.keys(ranges).sort(), ['CookTime', 'PrepTime', 'Rating', 'Servings']);
  for (const [name, { fallback, min, max }] of Object.entries(ranges)) {
    const field = name[0].toLowerCase() + name.slice(1);
    assert.equal(read({})[field], fallback, `${field} default`);
    assert.equal(read({ [field]: -1e9 })[field], min, `${field} min`);
    assert.equal(read({ [field]: 1e9 })[field], max, `${field} max`);
  }
  const text = (name) => new RegExp(`public const string ${name} = "(\\w+)";`).exec(RECIPE_RULES)[1];
  assert.equal(read({}).category, text('DefaultCategory'));
  assert.equal(read({}).difficulty, text('DefaultDifficulty'));
  assert.equal(read({ tags: Array.from({ length: 99 }, (_, i) => `t${i}`) }).tags.length, recipe.MaxTags);
});

test('a save that was sent twice is compared with what the API stores for a value past a limit', () => {
  for (const [name, { min, max }] of Object.entries(ranges)) {
    const field = name[0].toLowerCase() + name.slice(1);
    assert.ok(sentFieldsMatch({ [field]: -1e9 }, { [field]: min }), `${field} min`);
    assert.ok(sentFieldsMatch({ [field]: 1e9 }, { [field]: max }), `${field} max`);
  }
  const tags = Array.from({ length: 99 }, (_, i) => `t${i}`);
  assert.ok(sentFieldsMatch({ tags }, { tags: tags.slice(0, recipe.MaxTags) }));
});

// Over a limit: sharedRecipePage.test.mjs.
test('the largest recipe the API can save is shown whole when it is shared', async () => {
  // U+0001 takes six characters in JSON, the most any character does.
  const letter = '\u0001';
  const text = (length) => letter.repeat(length);
  const link = 'https://a.example/';
  const field = text(recipe.MaxIngredientFieldLength);
  const shared = {
    title: text(recipe.MaxTitleLength),
    description: text(recipe.MaxDescriptionLength),
    category: 'Dinner',
    difficulty: 'Easy',
    prepTime: ranges.PrepTime.max,
    cookTime: ranges.CookTime.max,
    servings: ranges.Servings.max,
    tags: Array.from({ length: recipe.MaxTags }, (_, i) => String(i).padEnd(recipe.MaxTagLength, letter)),
    ingredients: Array(recipe.MaxIngredients).fill({ id: field, amount: field, unit: field, item: field }),
    steps: Array(recipe.MaxSteps).fill(text(recipe.MaxStepLength)),
    imageUrl: link.padEnd(recipe.MaxUrlLength, 'x'),
    sourceUrl: link.padEnd(recipe.MaxUrlLength, 'x'),
  };
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ recipe: shared, reportEmail: 'reports@example.test' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  const answer = await readSharedRecipe('a'.repeat(43), { signal: new AbortController().signal });
  assert.equal(answer.kind, 'found');
  assert.deepEqual(answer.recipe, shared);
});
