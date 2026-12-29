// "Add from recipes" on the shopping list, without the screen: which recipes are passed on and in
// what order, the servings' limits, and what the dialog says the addition would do. That sentence
// is checked against what addRecipesToList really does to the same list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KITCHEN_LIMITS } from '../src/types/kitchen.ts';
import { makeId } from '../src/utils/format.ts';
import { clampServings, MAX_SERVINGS, RECIPES_NOT_LOADED_MESSAGE } from '../src/utils/mealPlan.ts';
import { LIST_FULL_MESSAGE, matchesText, NO_RECIPES_MESSAGE } from '../src/utils/sharedMessages.ts';
import { addRecipesToList } from '../src/utils/shoppingList.ts';
import {
  canChoose,
  choiceOutcome,
  chosenAdditions,
  pickerProblem,
  recipesByTitle,
  stepped,
  stillThere,
  toggled,
} from '../src/utils/shoppingRecipeChoices.ts';

// The two answers of the one trial addition: the sentence, and whether there is anything to add.
const choiceSummary = (list, additions) => choiceOutcome(list, additions).summary;
const anyFits = (list, additions) => choiceOutcome(list, additions).canAdd;

const ROOM = ' Clear the checked items or delete some to make room.';
const LIST_FULL = 'The list is full. Clear the checked items or delete some first.';
const ingredient = (item, i) => ({ id: `i${i}`, amount: '1', unit: 'cup', item });
const recipe = (title, servings, ...items) => ({
  id: title.toLowerCase(),
  userId: 'u',
  title,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 0,
  cookTime: 0,
  servings,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: items.map(ingredient),
  steps: [],
  notes: '',
  createdAt: '',
  updatedAt: '',
});
const SOUP = recipe('Soup', 4, 'stock', 'leeks');
const CAKE = recipe('Cake', 8, 'flour', 'sugar', 'eggs');
const BREAD = recipe('Bread', 0, 'flour');
const WATER = recipe('Water', 2);
const ALL = [SOUP, WATER, CAKE, BREAD];

const line = (id) => ({ id, amount: '', unit: '', item: `thing ${id}`, checked: false, sources: [] });
const listOf = (count) => ({ items: Array.from({ length: count }, (_, i) => line(`stored-${i}`)) });
const once = (...recipes) => recipes.map((r) => ({ recipe: r, factor: 1 }));
const choose = (...recipes) => recipes.reduce(toggled, new Map());

function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

test('nothing chosen, one of each, and several', () => {
  const empty = listOf(0);
  assert.equal(choiceSummary(empty, []), 'No recipes chosen.');
  assert.equal(choiceSummary(empty, once(BREAD)), '1 recipe chosen, 1 ingredient.');
  assert.equal(choiceSummary(empty, once(SOUP)), '1 recipe chosen, 2 ingredients.');
  // The flour of both is one line on the list, and still two ingredients that were added.
  assert.equal(choiceSummary(empty, once(BREAD, CAKE, SOUP)), '3 recipes chosen, 6 ingredients.');
});

test('an ingredient without a name is not counted', () => {
  const stew = { ...SOUP, ingredients: [...SOUP.ingredients, ingredient('   ', 9)] };
  assert.equal(choiceSummary(listOf(0), once(stew)), '1 recipe chosen, 2 ingredients.');
});

test('near the limit it says how many fit, as many as are then really added', () => {
  // One fits, several fit.
  for (const [free, fit, only] of [[2, 2, 'Only 2 fit'], [1, 1, 'Only 1 fits'], [4, 4, 'Only 4 fit']]) {
    const list = listOf(KITCHEN_LIMITS.shoppingItems - free);
    const additions = once(CAKE, SOUP);
    const real = addRecipesToList(list, additions, makeId());
    assert.deepEqual([real.added, real.leftOut], [fit, 5 - fit], `${free} free`);
    assert.equal(choiceSummary(list, additions), `2 recipes chosen, 5 ingredients. ${only}, because the list is almost full.${ROOM}`);
    assert.ok(anyFits(list, additions), `${free} free`);
  }
  // Exactly enough room: nothing is left out, so nothing is said of it.
  const justEnough = listOf(KITCHEN_LIMITS.shoppingItems - 5);
  assert.equal(choiceSummary(justEnough, once(CAKE, SOUP)), '2 recipes chosen, 5 ingredients.');
});

test('what merges into a line that fitted is counted as fitting', () => {
  // One free line: Bread's flour takes it, and Cake's flour is added to that same line.
  const list = listOf(KITCHEN_LIMITS.shoppingItems - 1);
  const real = addRecipesToList(list, once(BREAD, CAKE), makeId());
  assert.deepEqual([real.added, real.leftOut], [2, 2]);
  assert.equal(
    choiceSummary(list, once(BREAD, CAKE)),
    `2 recipes chosen, 4 ingredients. Only 2 fit, because the list is almost full.${ROOM}`
  );
});

test('more than a list can hold, chosen for a list with no lines: it is not called almost full', () => {
  const many = (n) => recipe('Feast', 4, ...Array.from({ length: n }, (_, i) => `thing ${i}`));
  const over = once(many(KITCHEN_LIMITS.shoppingItems + 3));
  const real = addRecipesToList(listOf(0), over, makeId());
  assert.deepEqual([real.added, real.leftOut], [KITCHEN_LIMITS.shoppingItems, 3]);
  const said = choiceSummary(listOf(0), over);
  assert.equal(said, `1 recipe chosen, ${KITCHEN_LIMITS.shoppingItems + 3} ingredients. Only ${KITCHEN_LIMITS.shoppingItems} fit on one list.`);
  // There is nothing on it to clear or delete.
  assert.doesNotMatch(said, /almost full|Clear|delete|make room/);
  assert.ok(anyFits(listOf(0), over), 'what fits can still be added');
  // Exactly a list full: nothing is left out, so nothing is said of it.
  assert.equal(
    choiceSummary(listOf(0), once(many(KITCHEN_LIMITS.shoppingItems))),
    `1 recipe chosen, ${KITCHEN_LIMITS.shoppingItems} ingredients.`
  );
  // One line on the list is enough for the present words: that line can be deleted to make room.
  assert.equal(
    choiceSummary(listOf(1), over),
    `1 recipe chosen, ${KITCHEN_LIMITS.shoppingItems + 3} ingredients. Only ${KITCHEN_LIMITS.shoppingItems - 1} fit, because the list is almost full.${ROOM}`
  );
});

test('"fits" for the one that fits on a list with no lines', () => {
  // No list holds one line only, so the limit is lowered for this sentence and put back after it.
  const limit = KITCHEN_LIMITS.shoppingItems;
  KITCHEN_LIMITS.shoppingItems = 1;
  try {
    assert.equal(choiceSummary(listOf(0), once(SOUP)), '1 recipe chosen, 2 ingredients. Only 1 fits on one list.');
  } finally {
    KITCHEN_LIMITS.shoppingItems = limit;
  }
  assert.equal(choiceSummary(listOf(0), once(SOUP)), '1 recipe chosen, 2 ingredients.', 'the limit is back');
});

test('a full list takes nothing, and no recipe can be chosen for it', () => {
  const full = listOf(KITCHEN_LIMITS.shoppingItems);
  assert.equal(addRecipesToList(full, once(SOUP), makeId()).added, 0);
  // What was chosen before the list filled up: not "Only 0 fit", but that the list is full.
  assert.equal(choiceSummary(full, once(SOUP)), `1 recipe chosen, 2 ingredients. ${LIST_FULL}`);
  assert.equal(choiceSummary(full, once(CAKE, SOUP)), `2 recipes chosen, 5 ingredients. ${LIST_FULL}`);
  assert.ok(!/Only|almost/.test(choiceSummary(full, once(SOUP))));
  assert.equal(pickerProblem(full, ALL, true), LIST_FULL);
  assert.equal(pickerProblem(listOf(KITCHEN_LIMITS.shoppingItems - 1), ALL, true), null);
});

test('there is something to add only when a recipe is chosen and one ingredient of it fits', () => {
  const full = listOf(KITCHEN_LIMITS.shoppingItems);
  assert.ok(anyFits(listOf(0), once(SOUP)));
  assert.ok(anyFits(listOf(KITCHEN_LIMITS.shoppingItems - 1), once(SOUP)), 'one of the two fits');
  assert.ok(!anyFits(listOf(0), []), 'nothing is chosen');
  assert.ok(!anyFits(full, once(SOUP)), 'the list is full');
  assert.equal(full.items.length, KITCHEN_LIMITS.shoppingItems, 'asking changes nothing');
});

test('the sentences said in two places are the same words in both', () => {
  // Under the box to add an item (shoppingListView.test.mjs) and in the dialog.
  assert.equal(LIST_FULL_MESSAGE, LIST_FULL);
  // In the meal plan's "Add a recipe" (mealPlanView.test.mjs) and in the dialog.
  assert.equal(NO_RECIPES_MESSAGE, 'You have no recipes yet. Add one under Recipes first.');
});

test('working it out changes nothing, and can be done again on the same list', () => {
  const list = deepFreeze(listOf(3));
  const additions = deepFreeze(once(SOUP));
  assert.equal(choiceSummary(list, additions), '1 recipe chosen, 2 ingredients.');
  assert.equal(choiceSummary(list, additions), '1 recipe chosen, 2 ingredients.');
  assert.equal(list.items.length, 3);
  // Nor after the recipe was really added: adding it again adds its ingredients again.
  const added = addRecipesToList(list, additions, makeId()).list;
  assert.equal(added.items.length, 5);
  assert.equal(choiceSummary(added, additions), '1 recipe chosen, 2 ingredients.');
});

test('why no recipe can be chosen: not loaded comes before none, and none before a full list', () => {
  const full = listOf(KITCHEN_LIMITS.shoppingItems);
  assert.equal(pickerProblem(full, [], false), RECIPES_NOT_LOADED_MESSAGE);
  assert.equal(pickerProblem(listOf(0), ALL, false), RECIPES_NOT_LOADED_MESSAGE);
  assert.equal(pickerProblem(full, [], true), 'You have no recipes yet. Add one under Recipes first.');
  assert.equal(pickerProblem(full, ALL, true), LIST_FULL);
  assert.equal(pickerProblem(listOf(0), ALL, true), null);
});

test('the chosen recipes are passed on A to Z, each with the factor for its servings', () => {
  // Chosen in another order than they are listed in.
  let choices = choose(SOUP, BREAD, CAKE);
  choices = stepped(stepped(choices, 'soup', 1), 'soup', 1);
  choices = stepped(choices, 'cake', -1);
  choices = stepped(choices, 'bread', 1);
  assert.deepEqual(chosenAdditions(ALL, choices), [
    // Saved without servings: it cannot be scaled, whatever was counted for it.
    { recipe: BREAD, factor: 1 },
    { recipe: CAKE, factor: 7 / 8 },
    { recipe: SOUP, factor: 6 / 4 },
  ]);
  assert.deepEqual(chosenAdditions(ALL, new Map()), []);
});

test('a recipe that names no ingredient cannot be chosen, and is not passed on', () => {
  assert.ok(canChoose(SOUP) && !canChoose(WATER));
  assert.ok(!canChoose({ ...SOUP, ingredients: [ingredient('  ', 0)] }), 'only a blank row');
  assert.deepEqual(chosenAdditions(ALL, choose(WATER, SOUP)), [{ recipe: SOUP, factor: 1 }]);
});

test('a recipe is chosen for its own servings, and taken out by choosing it again', () => {
  const choices = choose(SOUP, CAKE);
  assert.deepEqual([...choices], [['soup', 4], ['cake', 8]]);
  assert.deepEqual([...toggled(choices, SOUP)], [['cake', 8]]);
  // Chosen again, it starts from its own servings.
  assert.equal(toggled(toggled(stepped(choices, 'soup', 1), SOUP), SOUP).get('soup'), 4);
});

test('the servings stay between 1 and 100', () => {
  let choices = choose(recipe('Stock', 2, 'bones'), recipe('Feast', 99, 'ham'), recipe('Banquet', 250, 'ham'));
  assert.equal(choices.get('banquet'), 100, 'a recipe for more starts at the most');
  for (let i = 0; i < 3; i++) choices = stepped(stepped(choices, 'stock', -1), 'feast', 1);
  assert.deepEqual([choices.get('stock'), choices.get('feast')], [1, 100]);
  assert.equal(stepped(choices, 'stock', 1).get('stock'), 2);
  assert.equal(stepped(choices, 'feast', -1).get('feast'), 99);
  assert.ok(stepped(choices, 'not-chosen', 1) === choices, 'only a chosen recipe has servings');
});

test('the servings are those a meal plan can hold: whole numbers, with the plan\'s own limit', () => {
  const odd = [recipe('Half', 2.5, 'x'), recipe('Bit', 0.2, 'x'), recipe('Unknown', NaN, 'x'), recipe('Minus', -3, 'x'), recipe('Most', 100.4, 'x')];
  const choices = choose(...odd);
  // Not 2.5 or NaN servings, which the buttons would count on from: "3.5 servings", "NaN servings".
  assert.deepEqual([...choices.values()], [3, 1, 1, 1, 100]);
  assert.deepEqual([...choices.values()], odd.map((r) => clampServings(r.servings)), 'as the meal plan starts from');
  assert.ok([...choices.values()].every(Number.isInteger));
  assert.equal(stepped(choices, 'half', 1).get('half'), 4);
  assert.equal(stepped(choices, 'unknown', 1).get('unknown'), 2);
  // The most is the plan's, not a number of this dialog's own.
  assert.equal(stepped(choices, 'most', 1).get('most'), MAX_SERVINGS);
  assert.equal(stepped(stepped(choose(recipe('Feast', MAX_SERVINGS - 1, 'ham')), 'feast', 1), 'feast', 1).get('feast'), MAX_SERVINGS);
});

test('a recipe that is gone, or has lost its ingredients, is dropped; the others stay as they are', () => {
  const choices = stepped(choose(SOUP, CAKE), 'cake', 1);
  assert.ok(stillThere(choices, ALL) === choices, 'the same choices when nothing is gone');
  assert.deepEqual([...stillThere(choices, [CAKE, BREAD])], [['cake', 9]]);
  assert.deepEqual([...stillThere(choices, [{ ...SOUP, ingredients: [] }, CAKE])], [['cake', 9]]);
  assert.equal(stillThere(choices, []).size, 0);
});

test('the recipes are listed A to Z, and searched as in the meal plan', () => {
  const titles = (search) => recipesByTitle(ALL, search).map((r) => r.title);
  assert.deepEqual(titles(''), ['Bread', 'Cake', 'Soup', 'Water']);
  assert.deepEqual(titles('FLOUR'), ['Bread', 'Cake'], 'an ingredient is found too');
  assert.deepEqual(titles('zzz'), []);
  assert.deepEqual([matchesText(0), matchesText(1), matchesText(4)], ['No recipes match your search.', '1 recipe', '4 recipes']);
});
