// The shopping list's changes: what is combined and what is not, the limits, and that every change
// can be applied again to a list that already holds it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KITCHEN_LIMITS } from '../src/types/kitchen.ts';
import { makeId, parseQuantity } from '../src/utils/format.ts';
import { SHOPPING_LIST } from '../src/utils/kitchenSanitize.ts';
import { scaleIngredient } from '../src/utils/scaleIngredient.ts';
import {
  addItem,
  addRecipesToList,
  editRow,
  fieldsProblem,
  listAsText,
  removeCheckedItems,
  removeItems,
  setChecked,
  shoppingRows,
  typedItem,
} from '../src/utils/shoppingList.ts';

const EMPTY = { items: [] };
const ingredient = ([amount, unit, item]) => ({ id: 'same-id', amount, unit, item });
const recipe = (title, ...rows) => ({ id: title, title, ingredients: rows.map(ingredient) });
const add = (current, ...recipes) =>
  addRecipesToList(current, recipes.map((r) => ({ recipe: r, factor: 1 })), makeId());
const texts = (items) => items.map(({ amount, unit, item }) => [amount, unit, item]);
const stored = (list) => texts(list.items);
const shown = (list) => texts(shoppingRows(list).map((row) => row.item));
const line = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });

function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

// One recipe per row; what the list then says.
const COMBINATIONS = [
  ['same unit', [['1', 'cup', 'milk'], ['2', 'cup', 'milk']], [['3', 'cups', 'milk']]],
  ['case and spaces', [['1', 'Cup', 'Olive  Oil'], ['1', 'cups ', ' olive oil']], [['2', 'cups', 'Olive  Oil']]],
  ['plural -s', [['1', '', 'onion'], ['2', '', 'onions']], [['3', '', 'onions']]],
  ['plural -es', [['2', '', 'tomatoes'], ['1', '', 'tomato']], [['3', '', 'tomatoes']]],
  ['plural -ies', [['1', 'cup', 'cherry'], ['1', 'cup', 'cherries']], [['2', 'cups', 'cherries']]],
  ['plural before a comma', [['1', '', 'onion, diced'], ['2', '', 'onions, diced']], [['3', '', 'onions, diced']]],
  ['tsp to tbsp', [['1', 'tbsp', 'oil'], ['3', 'tsp', 'oil']], [['2', 'tbsp', 'oil']]],
  ['tbsp to cup', [['1', 'cup', 'oil'], ['4', 'tbsp', 'oil']], [['1 1/4', 'cups', 'oil']]],
  ['a cup and a teaspoon is not a cup', [['1', 'cup', 'oil'], ['1', 'tsp', 'oil']], [['1 cup + 1 tsp', '', 'oil']]],
  ['half a cup and two spoons', [['1/2', 'cup', 'flour'], ['2', 'tbsp', 'flour']], [['1/2 cup + 2 tbsp', '', 'flour']]],
  ['an eighth of a cup is two spoons', [['1/2', 'cup', 'flour'], ['1/8', 'cup', 'flour']], [['1/2 cup + 2 tbsp', '', 'flour']]],
  ['a third and a quarter of a cup', [['1/3', 'cup', 'rice'], ['1/4', 'cup', 'rice']], [['1/2 cup + 4 tsp', '', 'rice']]],
  ['never three parts', [['1', 'cup', 'oil'], ['2', 'tbsp', 'oil'], ['1', 'tsp', 'oil']], [['1 cup + 7 tsp', '', 'oil']]],
  ['cups in the plural in two parts', [['1 1/2', 'cups', 'oil'], ['1', 'tbsp', 'oil']], [['1 1/2 cups + 1 tbsp', '', 'oil']]],
  ['a few spoons are not cups', [['1/4', 'cup', 'oil'], ['2', 'tbsp', 'oil']], [['6', 'tbsp', 'oil']]],
  ['two kinds of spoon', [['1', 'tbsp', 'soy sauce'], ['1/2', 'tsp', 'soy sauce']], [['1 tbsp + 1/2 tsp', '', 'soy sauce']]],
  ['a third of a spoon', [['1', 'cup', 'oil'], ['1/3', 'tsp', 'oil']], [['1 cup + 1/3 tsp', '', 'oil']]],
  ['g to kg', [['1', 'kg', 'flour'], ['500', 'g', 'flour']], [['1.5', 'kg', 'flour']]],
  ['metric in decimals', [['1', 'kg', 'flour'], ['200', 'g', 'flour']], [['1.2', 'kg', 'flour']]],
  ['a small part of a kilogram is kept', [['1', 'kg', 'flour'], ['5', 'g', 'flour']], [['1005', 'g', 'flour']]],
  ['ml to l', [['750', 'ml', 'stock'], ['1', 'L', 'stock']], [['1.75', 'l', 'stock']]],
  ['oz to lb', [['8', 'oz', 'beef'], ['1', 'lb', 'beef']], [['1 1/2', 'lb', 'beef']]],
  ['oz that make no neat pound', [['3', 'oz', 'beef'], ['1', 'lb', 'beef']], [['1 lb 3 oz', '', 'beef']]],
  ['whole pounds before ounces', [['1 1/4', 'lb', 'beef'], ['3', 'oz', 'beef']], [['1 lb 7 oz', '', 'beef']]],
  ['less than a pound', [['1/2', 'lb', 'beef'], ['3', 'oz', 'beef']], [['11', 'oz', 'beef']]],
  ['no larger unit than the recipes use', [['14', 'oz', 'tomatoes'], ['14', 'oz', 'tomatoes']], [['28', 'oz', 'tomatoes']]],
  ['rounded thirds of a cup', [['0.333', 'cup', 'oil'], ['0.333', 'cup', 'oil'], ['0.333', 'cup', 'oil']], [['1', 'cup', 'oil']]],
  ['two measures in one amount', [['1 cup + 1 tsp', '', 'milk'], ['1', 'tsp', 'milk']], [['1 cup + 2 tsp', '', 'milk']]],
  ['a unit typed with the amount', [['2 cups', '', 'milk'], ['1', 'cup', 'milk']], [['3', 'cups', 'milk']]],
  ['no amount', [['', '', 'salt to taste'], ['', '', 'Salt to taste']], [['', '', 'salt to taste']]],
  ['a can and a can', [['1', 'can', 'beans'], ['1', 'can', 'beans']], [['2', 'cans', 'beans']]],
  ['long unit names', [['1', 'pound', 'beef'], ['2', 'lbs.', 'beef']], [['3', 'lb', 'beef']]],
  ['fractions stay exact', [['1/3', 'cup', 'rice'], ['1/3', 'cup', 'rice'], ['1/3', 'cup', 'rice']], [['1', 'cup', 'rice']]],
  ['mixed numbers', [['1 1/2', 'cup', 'rice'], ['1/2', 'cup', 'rice']], [['2', 'cups', 'rice']]],
  ['decimals', [['0.1', 'kg', 'rice'], ['0.4', 'kg', 'rice']], [['500', 'g', 'rice']]],
  ['fraction characters', [['\u00BD', 'cup', 'rice'], ['1\u00BD', 'cup', 'rice']], [['2', 'cups', 'rice']]],
  ['other units', [['1', 'can', 'beans'], ['2', 'cans', 'beans']], [['3', 'cans', 'beans']]],
  ['the same words in different accents', [['1', '', 'jalape\u00F1o'], ['1', '', 'jalapen\u0303o']], [['2', '', 'jalape\u00F1o']]],
  ['a percentage in the name', [['1', 'cup', '2% milk'], ['1', 'cup', '2% milk']], [['2', 'cups', '2% milk']]],
];

const SEPARATE = [
  ['volume and weight', ['1', 'cup', 'flour'], ['200', 'g', 'flour']],
  ['cans and grams', ['2', 'cans', 'tomatoes'], ['200', 'g', 'tomatoes']],
  ['US and metric weight', ['1', 'lb', 'beef'], ['500', 'g', 'beef']],
  ['US and metric volume', ['1', 'cup', 'milk'], ['250', 'ml', 'milk']],
  ['a unit and none', ['1', '', 'onion'], ['1', 'cup', 'onion']],
  ['ounces and fluid ounces', ['8', 'oz', 'milk'], ['8', 'fl oz', 'milk']],
  ['T and t', ['1', 'T', 'salt'], ['1', 't', 'salt']],
  ['sizes', ['1', 'large', 'egg'], ['1', 'small', 'egg']],
  ['a range', ['1-2', '', 'onions'], ['1', '', 'onion']],
  ['two ranges', ['1-2', '', 'onions'], ['1-2', '', 'onions']],
  ['a pinch', ['a pinch', '', 'salt'], ['a pinch', '', 'salt']],
  ['no amount, but one in the item', ['', '', 'about 2 cups flour'], ['', '', 'about 2 cups flour']],
  ['no amount, but one in words', ['', '', 'juice of a lemon'], ['', '', 'juice of a lemon']],
  ['no amount, but a unit', ['', 'cup', 'flour'], ['', 'cup', 'flour']],
  ['no amount, other preparation', ['', '', 'salt, flaky'], ['', '', 'salt, fine']],
  ['no amount, spice and vegetable', ['', '', 'pepper'], ['', '', 'peppers']],
  ['a second measure in brackets', ['1', 'cup', 'butter (two sticks)'], ['1', 'cup', 'butter (two sticks)']],
  ['two measures the wrong way round', ['1 tsp 1 cup', '', 'milk'], ['1', 'cup', 'milk']],
  ['no amount and one', ['', '', 'onion'], ['1', '', 'onion']],
  ['zero', ['0', 'cup', 'sugar'], ['1', 'cup', 'sugar']],
  ['a negative number', ['-1', 'cup', 'sugar'], ['1', 'cup', 'sugar']],
  ['a division by zero', ['1/0', 'cup', 'sugar'], ['1', 'cup', 'sugar']],
  ['not a number', ['NaN', 'cup', 'sugar'], ['1e3', 'cup', 'sugar']],
  ['a number too long to be one', ['9'.repeat(300), 'g', 'sugar'], ['1', 'g', 'sugar']],
  ['a comma that may be thousands', ['1,000', 'g', 'sugar'], ['1', 'g', 'sugar']],
  ['other foods', ['1', 'cup', 'red onion'], ['1', 'cup', 'onion']],
  ['other preparation', ['1', '', 'onion, diced'], ['1', '', 'onion']],
  ['the spice and the vegetable', ['1', 'tbsp', 'pepper'], ['1', 'tbsp', 'peppers']],
  ['short words that only look plural', ['1', 'cup', 'ga'], ['1', 'cup', 'gas']],
  ['a second amount in the item', ['1', 'cup', 'sugar plus 2 tbsp'], ['1', 'cup', 'sugar plus 2 tbsp']],
  ['a second amount in words', ['1', 'cup', 'sugar plus a tablespoon'], ['1', 'cup', 'sugar plus a tablespoon']],
  ['a size in the item', ['1', '', 'chicken breast (200 g)'], ['1', '', 'chicken breast (200 g)']],
  ['a second amount in the unit', ['1', 'cup + 2 tbsp', 'sugar'], ['1', 'cup + 2 tbsp', 'sugar']],
  ['words every object has', ['1', 'constructor', '__proto__'], ['1', 'toString', '__proto__']],
];

test('the table has at least 40 combinations', () => {
  assert.ok(COMBINATIONS.length + SEPARATE.length >= 40);
});

for (const [name, rows, expected] of COMBINATIONS) {
  test(`one line: ${name}`, () => {
    const { list, added, leftOut } = add(EMPTY, ...rows.map((row, i) => recipe(`R${i}`, row)));
    assert.deepEqual(stored(list), expected);
    assert.deepEqual(list.items[0].sources, rows.map((_, i) => `R${i}`));
    // Every ingredient counts as added, those merged into a line too.
    assert.deepEqual([added, leftOut], [rows.length, 0]);

    // Added one at a time, each keeps its own stored line, and the screen shows the total.
    const apart = rows.reduce((l, row, i) => add(l, recipe(`R${i}`, row)).list, EMPTY);
    assert.equal(apart.items.length, rows.length);
    assert.deepEqual(shown(apart), expected);
    const [row] = shoppingRows(apart);
    assert.deepEqual(row.item.sources, rows.map((_, i) => `R${i}`));
    assert.deepEqual(row.ids, apart.items.map((item) => item.id));
  });
}

for (const [name, first, second] of SEPARATE) {
  test(`two lines, each as written: ${name}`, () => {
    for (const [a, b] of [[first, second], [second, first]]) {
      const { list, added } = add(EMPTY, recipe('A', a), recipe('B', b));
      assert.deepEqual(stored(list), [a, b]);
      assert.deepEqual(shown(list), [a, b]);
      assert.deepEqual(list.items.map((item) => item.sources), [['A'], ['B']]);
      assert.equal(added, 2);
    }
  });
}

test('amounts are scaled exactly and rounded once', () => {
  const scaled = (row, factor, times = 1) =>
    stored(addRecipesToList(EMPTY, Array(times).fill({ recipe: recipe('R', row), factor }), makeId()).list);
  assert.deepEqual(scaled(['2', '', 'eggs'], 2), [['4', '', 'eggs']]);
  assert.deepEqual(scaled(['1', 'cup', 'milk'], 1 / 7, 7), [['1', 'cup', 'milk']]);
  assert.deepEqual(scaled(['100', 'g', 'rice'], 1 / 3, 3), [['100', 'g', 'rice']]);
  // What cannot be multiplied says how often it is needed.
  assert.deepEqual(scaled(['1-9', '', 'onions'], 2), [['2 x 1-9', '', 'onions']]);
  assert.deepEqual(scaled(['1', 'cup', 'sugar plus 2 tbsp'], 2), [['2 x 1', 'cup', 'sugar plus 2 tbsp']]);
  assert.deepEqual(scaled(['', '', 'about 2 cups flour'], 2), [['2 x', '', 'about 2 cups flour']]);
  assert.deepEqual(scaled(['', '', 'salt'], 2), [['', '', 'salt']]);
  for (const bad of [0, -1, NaN, Infinity]) assert.deepEqual(scaled(['2', '', 'eggs'], bad), [['2', '', 'eggs']]);
});

const times = (factor, ...rows) => addRecipesToList(EMPTY, [{ recipe: recipe('R', ...rows), factor }], makeId()).list;

test('one ingredient is scaled as the recipe window scales it, and "N x" is only for what that leaves', () => {
  const rows = [
    ['2-3', 'cloves', 'garlic'], ['1-2', '', 'onions'], ['1 to 2', '', 'limes'], ['1-9', '', 'chilies'], ['to taste', '', 'salt'], ['1', 'cup', 'milk (240 ml)'],
    ['2', '', '(14 oz) cans corn'], ['1', 'cup', 'butter (two sticks)'], ['5', 'tbsp', 'oil'], ['1', 'kg', 'flour'], ['', '', 'an egg'],
  ];
  for (const factor of [0.5, 1.5, 2, 13 / 4]) {
    const items = times(factor, ...rows).items;
    assert.equal(items.length, rows.length);
    rows.forEach(([amount, unit, item], i) => {
      const window = scaleIngredient({ amount, unit, item }, factor);
      if (window.unscaled) assert.match(items[i].amount, / x( |$)/, item);
      else assert.deepEqual([items[i].amount, items[i].item], [window.amount, window.item]);
    });
  }
  assert.deepEqual(stored(times(1.5, rows[0])), [['3-4 1/2', 'cloves', 'garlic']]);
  assert.deepEqual(stored(times(2, rows[0])), [['4-6', 'cloves', 'garlic']]);
  // The recipe window cannot read this one, but the total is certain.
  assert.deepEqual(stored(times(2, ['\u00BD', 'cup', 'rice'])), [['1', 'cup', 'rice']]);
  // A scaled second measure may be longer than it was; the item still fits.
  const long = `${'a'.repeat(293)} (5 ml)`;
  assert.equal(times(2, ['1', 'tsp', long]).items[0].item.length, 300);
});

test('units that only take an s follow the amount; other words stay', () => {
  const cases = [
    [['1', 'can', 'tomatoes'], 1.5, ['1 1/2', 'cans', 'tomatoes']],
    [['2', 'cans', 'tomatoes'], 0.5, ['1', 'can', 'tomatoes']],
    [['1', 'clove', 'garlic'], 2, ['2', 'cloves', 'garlic']],
    [['1', 'cup', 'milk'], 2, ['2', 'cups', 'milk']],
    [['1', 'bunch', 'dill'], 2, ['2', 'bunch', 'dill']],
    [['1', 'can', 'tomatoes'], 1, ['1', 'can', 'tomatoes']],
  ];
  for (const [row, factor, expected] of cases) assert.deepEqual(stored(times(factor, row)), [expected], row.join(' '));
});

test('a row the old quick paste split inside its number is joined and read again', () => {
  const cases = [
    [['2', '', '-3 cloves garlic'], ['2-3', 'cloves', 'garlic'], ['4-6', 'cloves', 'garlic']],
    [['1', '', '\u00BD cups flour'], ['1 1/2', 'cups', 'flour'], ['3', 'cups', 'flour']],
    [['2', '', '% milk'], ['', '', '2% milk'], ['', '', '2% milk']],
    [['1', '', 'to 2 tbsp oil'], ['1-2', 'tbsp', 'oil'], ['2-4', 'tbsp', 'oil']],
    [['1', '', 'and a half cups flour'], ['1 1/2', 'cups', 'flour'], ['3', 'cups', 'flour']],
    // Not certainly one amount: the whole line, and how often.
    [['1', '', ',000 g flour'], ['', '', '1,000 g flour'], ['2 x', '', '1,000 g flour']],
    [['1', '', '-inch piece ginger'], ['', '', '1-inch piece ginger'], ['2 x', '', '1-inch piece ginger']],
    // Items that only begin much the same.
    [['2', '', 'oranges'], ['2', '', 'oranges'], ['4', '', 'oranges']],
  ];
  for (const [row, once, twice] of cases) {
    assert.deepEqual(stored(times(1, row)), [once], row.join(' '));
    assert.deepEqual(stored(times(2, row)), [twice], row.join(' '));
  }
  // So it is combined with the same thing from a recipe that was saved well.
  const { list } = add(EMPTY, recipe('Old', ['1', '', '\u00BD cups flour']), recipe('New', ['1/2', 'cup', 'flour']));
  assert.deepEqual(stored(list), [['2', 'cups', 'flour']]);
});

test('two recipes print a tidy list, added together or one by one', () => {
  const a = recipe('A', ['1', 'cup', 'milk'], ['1', 'lb', 'butter'], ['2-3', 'cloves', 'garlic'], ['', '', 'salt to taste'], ['1', 'can', 'tomatoes']);
  const b = recipe('B', ['1', 'tsp', 'milk'], ['3', 'oz', 'butter'], ['', '', 'salt to taste']);
  const text = '- 1 cup + 1 tsp milk\n- 1 lb 3 oz butter\n- 2-3 cloves garlic\n- salt to taste\n- 1 can tomatoes';
  const together = add(EMPTY, a, b);
  assert.equal(listAsText(together.list), text);
  assert.deepEqual([together.added, together.leftOut], [8, 0]);
  const apart = add(add(EMPTY, a).list, b).list;
  assert.equal(listAsText(apart), text);
  // One by one, each stored line is as its recipe has it.
  assert.deepEqual(stored(apart), [...a.ingredients, ...b.ingredients].map(({ amount, unit, item }) => [amount, unit, item]));
  // What was stored in two parts still adds up with a later recipe.
  assert.match(listAsText(add(together.list, b).list), /^- 1 cup \+ 2 tsp milk\n- 1 lb 6 oz butter\n/);
});

test('every whole number of teaspoons and ounces is written exactly, in two parts at most', () => {
  const size = { cup: 48, cups: 48, tbsp: 3, tsp: 1, lb: 16, oz: 1 };
  const worth = (text) =>
    [...text.matchAll(/([\d/]+(?: \d\/\d)?) ([a-z]+)/g)].reduce((sum, [, amount, unit]) => sum + parseQuantity(amount) * size[unit], 0);
  for (const [larger, smaller] of [['cup', 'tsp'], ['lb', 'oz']]) {
    for (let count = 1; count <= 200; count++) {
      const [[amount, unit]] = stored(add(EMPTY, recipe('A', ['1', larger, 'x']), recipe('B', [String(count), smaller, 'x'])).list);
      const text = `${amount} ${unit}`.trim();
      assert.ok(Math.abs(worth(text) - size[larger] - count) < 1e-9, `${count}: ${text}`);
      assert.ok(text.match(/[a-z]+/g).length <= 2, text);
    }
  }
});

test('a row in two parts, and one without an amount, are edited as one', () => {
  const start = deepFreeze({
    items: [
      line('a', { amount: '1', unit: 'cup', item: 'milk', sources: ['A'] }), line('s1', { item: 'salt', sources: ['A'] }),
      line('b', { amount: '1', unit: 'tsp', item: 'milk', sources: ['B'] }), line('s2', { item: 'salt', sources: ['B'] }),
    ],
  });
  const [milk, salt] = shoppingRows(start);
  assert.deepEqual([milk.item.amount, milk.item.unit, milk.ids], ['1 cup + 1 tsp', '', ['a', 'b']]);
  assert.deepEqual([salt.ids, salt.item.sources], [['s1', 's2'], ['A', 'B']]);
  const cases = [
    [editRow(milk, { item: 'oat milk' }), [['1 cup + 1 tsp', '', 'oat milk'], ['', '', 'salt']], 4],
    [editRow(milk, { amount: '2 cups' }), [['2 cups', '', 'milk'], ['', '', 'salt']], 3],
    [editRow(milk, { amount: '2', unit: 'cups' }), [['2', 'cups', 'milk'], ['', '', 'salt']], 3],
    [editRow(milk, { amount: '' }), [['', '', 'milk'], ['', '', 'salt']], 3],
    [editRow(salt, { item: 'sea salt' }), [['1 cup + 1 tsp', '', 'milk'], ['', '', 'sea salt']], 4],
    [editRow(salt, { amount: '1', unit: 'tsp' }), [['1 cup + 1 tsp', '', 'milk'], ['1', 'tsp', 'salt']], 3],
  ];
  for (const [change, expected, lines] of cases) {
    const once = deepFreeze(change(start));
    assert.deepEqual(shown(once), expected);
    assert.equal(once.items.length, lines);
    assert.deepEqual(change(once), once);
  }
  // A new total typed with its unit still adds up with the next recipe.
  assert.deepEqual(shown(add(editRow(milk, { amount: '2 cups' })(start), recipe('C', ['1', 'cup', 'milk'])).list)[0], ['3', 'cups', 'milk']);
});

test('an addition with two-part totals, joined rows and shared salt does nothing the second time', () => {
  const first = recipe('A', ['1', 'cup', 'milk'], ['', '', 'salt'], ['2', '', '-3 cloves garlic']);
  const second = recipe('B', ['1', 'tsp', 'milk'], ['', '', 'salt']);
  const id = makeId();
  const apply = (current) => addRecipesToList(current, [first, second].map((r) => ({ recipe: r, factor: 1.5 })), id).list;
  const once = deepFreeze(apply(EMPTY));
  assert.deepEqual(stored(once), [['1 1/2 cups + 1 1/2 tsp', '', 'milk'], ['', '', 'salt'], ['3-4 1/2', 'cloves', 'garlic']]);
  assert.equal(apply(once), once);
});

test('a checked line is not increased, and nothing given is changed', () => {
  const current = deepFreeze({ items: [line('a', { amount: '2', item: 'eggs', checked: true, sources: ['Cake'] })] });
  const { list } = add(current, deepFreeze(recipe('Omelette', ['3', '', 'eggs'])));
  assert.deepEqual(shown(list), [['2', '', 'eggs'], ['3', '', 'eggs']]);
  assert.deepEqual(shoppingRows(list).map((row) => row.item.checked), [true, false]);
});

test('a tick taken back puts back what was ticked, and no more', () => {
  const start = deepFreeze({
    items: [line('a', { amount: '2', item: 'eggs', checked: true }), line('b', { amount: '3', item: 'eggs' }), line('s', { item: 'salt', checked: true }), line('t', { item: 'salt' })],
  });
  const row = (list, id) => shoppingRows(list).find(({ ids }) => ids.includes(id));
  const ticked = setChecked(row(start, 't').ids, true)(setChecked(row(start, 'b').ids, true)(start));
  // Done has each amount as it was bought. Without one there is nothing to add up, so salt is one row.
  assert.deepEqual(shown(ticked), [['2', '', 'eggs'], ['3', '', 'eggs'], ['', '', 'salt']]);
  assert.equal(listAsText(ticked), '');

  const back = setChecked(row(ticked, 'b').ids, false)(ticked);
  assert.equal(listAsText(back), '- 3 eggs');
  assert.deepEqual(back.items.map((item) => item.checked), [true, false, true, true]);
  assert.equal(listAsText(setChecked(row(ticked, 's').ids, false)(ticked)), '- salt');
  // With both back, they add up again.
  assert.equal(listAsText(setChecked(row(back, 'a').ids, false)(back)), '- 5 eggs');

  const clearDone = (list) => removeCheckedItems(shoppingRows(list).filter(({ item }) => item.checked).flatMap(({ ids }) => ids))(list);
  assert.deepEqual(clearDone(ticked), EMPTY);
  assert.deepEqual(clearDone(back).items, [start.items[1]]);
});

test('a line that nothing is combined with keeps its exact text', () => {
  assert.deepEqual(shown({ items: [line('a', { amount: '1.50', unit: 'Pounds', item: 'Beef' })] }), [['1.50', 'Pounds', 'Beef']]);
});

test('the same recipe added twice is added twice', () => {
  const eggs = recipe('Cake', ['2', '', 'eggs']);
  assert.deepEqual(stored(add(EMPTY, eggs, eggs).list), [['4', '', 'eggs']]);
  const [row] = shoppingRows(add(add(EMPTY, eggs).list, eggs).list);
  assert.deepEqual([row.item.amount, row.item.sources], ['4', ['Cake']]);
});

test('an addition applied again is added again once none of its own lines is left', () => {
  const start = deepFreeze({ items: [line('mine', { amount: '1', item: 'egg' })] });
  const id = makeId();
  const apply = (current) => addRecipesToList(current, [{ recipe: recipe('Cake', ['2', '', 'eggs']), factor: 1 }], id).list;
  const once = deepFreeze(apply(start));
  assert.equal(apply(once), once);
  const [eggs] = shoppingRows(once);

  const removed = removeItems([once.items[1].id])(once);
  assert.deepEqual(shown(apply(removed)), [['3', '', 'eggs']]);
  // A new total is kept in the row's first line, which here is not the addition's.
  const retyped = editRow(eggs, { amount: '9' })(once);
  assert.deepEqual(retyped.items.map((item) => item.id), ['mine']);
  assert.deepEqual(shown(apply(retyped)), [['11', '', 'eggs']]);
});

test('an addition applied again changes nothing while one of its lines is still stored', () => {
  const cake = recipe('Cake', ['2', '', 'eggs'], ['', '', 'salt']);
  const start = deepFreeze({ items: [line('mine', { amount: '1', item: 'egg' })] });
  const id = makeId();
  const apply = (current) => addRecipesToList(current, [{ recipe: cake, factor: 1 }], id).list;
  const once = deepFreeze(apply(start));
  assert.deepEqual(shown(once), [['3', '', 'eggs'], ['', '', 'salt']]);
  // The same result each time, and none of the lines that were there is touched.
  assert.deepEqual(apply(start), once);
  assert.equal(once.items[0], start.items[0]);
  assert.equal(apply(once), once);

  const [eggs, salt] = shoppingRows(once);
  const later = [
    (current) => add(current, cake).list,
    setChecked(eggs.ids, true),
    editRow(salt, { item: 'sea salt' }),
    editRow(eggs, { amount: '9' }),
    removeItems(eggs.ids),
  ];
  for (const change of later) {
    const changed = change(once);
    assert.notDeepEqual(changed, once);
    assert.equal(apply(changed), changed);
  }
  // On another device's version without it, it is added.
  assert.deepEqual(shown(apply({ items: [line('x')] })), [['', '', 'x'], ['2', '', 'eggs'], ['', '', 'salt']]);
});

test('ids fit the API and stay unique, and an addition id that could not be found again is refused', () => {
  const longest = 'a'.repeat(90);
  const many = recipe('R', ...Array.from({ length: 300 }, (_, i) => ['', '', `thing ${i}`]));
  const { list } = addRecipesToList(EMPTY, [{ recipe: many, factor: 1 }], longest);
  for (const { id } of list.items) assert.match(id, /^[A-Za-z0-9_-]{1,100}$/);
  assert.equal(new Set(list.items.map((item) => item.id)).size, 300);
  for (const id of ['', 'short', 'a'.repeat(91), 'with a space', undefined]) assert.throws(() => addRecipesToList(EMPTY, [], id));
});

test('added counts merged ingredients too, and leftOut only what the 300 lines had no room for', () => {
  const almostFull = { items: Array.from({ length: 299 }, (_, i) => line(`id${i}`)) };
  const { list, added, leftOut } = add(
    almostFull,
    recipe('R', ['1', '', 'new'], ['1', '', 'newer'], ['1', '', '   '], ['1', '', 'newest'], ['2', '', 'new'])
  );
  assert.equal(list.items.length, KITCHEN_LIMITS.shoppingItems);
  assert.deepEqual([added, leftOut], [2, 2]);
  assert.deepEqual(stored(list).at(-1), ['3', '', 'new']);

  const full = add(list, recipe('R', ['1', '', 'other'], ['', '', ' ']));
  assert.deepEqual([full.list, full.added, full.leftOut], [list, 0, 1]);
});

test('texts are cut to the limits, and a stored line names no more recipes than it may', () => {
  const long = recipe('t'.repeat(500), ['1'.repeat(400), 'u'.repeat(400), 'i'.repeat(400)]);
  const [item] = add(EMPTY, long).list.items;
  assert.deepEqual([item.amount, item.unit, item.item, item.sources[0]].map((text) => text.length), [300, 300, 300, 200]);

  const { list } = add(EMPTY, ...Array.from({ length: 12 }, (_, i) => recipe(`R${i}`, ['1', '', 'egg'])));
  assert.deepEqual(list.items.map(({ amount, sources }) => [amount, sources.length]), [['10', 10], ['2', 2]]);
  const [row] = shoppingRows(list);
  assert.deepEqual([row.item.amount, row.item.sources.length], ['12', 12]);
  assert.equal(editRow(row, { amount: '5' })(list).items[0].sources.length, 10);
});

test('long hostile text stays fast', () => {
  const started = performance.now();
  for (const text of ['s', ' ', '1', '1 ', '+', 'and ', '9%', '\u00BD', ',', 'e\u0301', '1/']) {
    const long = text.repeat(100_000);
    shoppingRows({ items: [line('a', { amount: long, unit: long, item: `a${long}` }), line('b', { amount: '1', unit: long, item: `a${long}` })] });
    typedItem(long);
  }
  assert.ok(performance.now() - started < 5000);
});

test('typed items are split only when that is certain', () => {
  const cases = [
    ['2 lb potatoes', ['2', 'lb', 'potatoes']],
    ['  1 1/2   cups rice ', ['1 1/2', 'cups', 'rice']],
    ['\u00BD onion', ['1/2', '', 'onion']],
    ['milk', ['', '', 'milk']],
    ['1-2 onions', ['1-2', '', 'onions']],
    ['2% milk', ['', '', '2% milk']],
    ['7up', ['', '', '7up']],
    ['2 lb', ['', '', '2 lb']],
    ['<img src=x onerror=alert(1)>', ['', '', '<img src=x onerror=alert(1)>']],
  ];
  for (const [text, expected] of cases) assert.deepEqual(texts([typedItem(text)]), [expected], text);
  assert.notEqual(typedItem('milk').id, typedItem('milk').id);
});

test('every change gives the same list when applied twice in a row', () => {
  const start = deepFreeze({ items: [line('a'), line('b', { checked: true }), line('c')] });
  const [a, , c] = shoppingRows(start);
  const cases = [
    [addItem(line('d')), [['a', false], ['b', true], ['c', false], ['d', false]]],
    [setChecked(['c'], true), [['a', false], ['b', true], ['c', true]]],
    [setChecked(['b'], false), [['a', false], ['b', false], ['c', false]]],
    [editRow(c, { item: 'cc' }), [['a', false], ['b', true], ['cc', false]]],
    [removeItems([...a.ids, 'c']), [['b', true]]],
    [removeCheckedItems(['b', 'c']), [['a', false], ['c', false]]],
    [setChecked(['gone'], true), [['a', false], ['b', true], ['c', false]]],
  ];
  for (const [change, expected] of cases) {
    const once = deepFreeze(change(start));
    assert.deepEqual(once.items.map((item) => [item.item, item.checked]), expected);
    assert.deepEqual(change(once), once);
  }
});

test('a new total replaces the lines it was made of; a new name goes to each of them', () => {
  const start = deepFreeze({
    items: [line('a', { amount: '2', item: 'eggs', sources: ['Cake'] }), line('x'), line('b', { amount: '1', item: 'egg', sources: ['Pie'] })],
  });
  const [eggs] = shoppingRows(start);
  assert.deepEqual(eggs.ids, ['a', 'b']);

  const total = editRow(eggs, { amount: '12' });
  const once = total(start);
  assert.deepEqual(once.items, [line('a', { amount: '12', item: 'eggs', sources: ['Cake', 'Pie'] }), line('x')]);
  assert.deepEqual(total(once), once);
  // The first line was removed elsewhere: the total is still kept.
  assert.deepEqual(shown(total(removeItems(['a'])(start))), [['', '', 'x'], ['12', '', 'eggs']]);

  const named = editRow(eggs, { item: 'brown eggs' })(start);
  assert.deepEqual(shown(named), [['3', '', 'brown eggs'], ['', '', 'x']]);
});

test('what another device added to a row meanwhile is not checked, cleared or lost', () => {
  const egg = recipe('R', ['1', '', 'egg']);
  const seen = add(EMPTY, egg).list;
  const [{ ids }] = shoppingRows(seen);
  const theirs = add(seen, egg).list;
  assert.deepEqual(setChecked(ids, true)(theirs).items.map((item) => item.checked), [true, false]);
  assert.deepEqual(shown(removeItems(ids)(theirs)), [['1', '', 'egg']]);
  assert.deepEqual(removeCheckedItems(ids)(theirs), theirs);
});

test('adding to a full list is refused aloud, and typed fields are checked', () => {
  const full = { items: Array.from({ length: 300 }, (_, i) => line(`id${i}`)) };
  assert.equal(SHOPPING_LIST.refusal(addItem(line('more'))(full)), 'The shopping list can hold 300 items at most.');
  assert.equal(addItem(line('id7'))(full), full, 'an item that is on it already is not refused');
  const fields = (changes) => fieldsProblem({ amount: '1', unit: 'g', item: 'x', ...changes });
  assert.equal(fields({}), null);
  assert.equal(fields({ item: 'x'.repeat(300) }), null);
  assert.equal(fields({ item: '  ' }), 'Enter an item.');
  assert.match(fields({ item: 'x'.repeat(301) }), /at most 300/);
  assert.match(fields({ amount: '1'.repeat(301) }), /at most 300/);
  assert.match(fields({ unit: 'g'.repeat(301) }), /at most 300/);
  assert.equal(fields({ amount: '1'.repeat(300), unit: 'g'.repeat(300) }), null);
});

test('a text that is cut to the limit is not cut through a character', () => {
  const tomato = '\ud83c\udf45';
  const cases = [
    // Doubled, the number in the item gets a digit longer.
    ['1/4', 'cup', `milk (60 ml) ${'a'.repeat(285)}${tomato}`],
    // An amount that cannot be read becomes '2 x about ...'.
    [`about 2 ${'a'.repeat(285)}${tomato.repeat(3)}`, '', 'tomatoes'],
    [`about 2 ${'a'.repeat(286)}${tomato.repeat(3)}`, '', 'tomatoes'],
    ['1'.repeat(299) + tomato, 'u'.repeat(299) + tomato, 'i'.repeat(299) + tomato],
  ];
  for (const row of cases) {
    for (const factor of [1, 2]) {
      const additions = [{ recipe: recipe('t'.repeat(199) + tomato, row), factor }];
      const [{ amount, unit, item, sources }] = addRecipesToList(EMPTY, additions, makeId('add')).list.items;
      for (const text of [amount, unit, item, ...sources]) {
        assert.doesNotMatch(text, /\p{Surrogate}/u);
        assert.ok(text.length <= 300);
      }
    }
  }
});

test('an item of U+0085 only is blank, as for the API', () => {
  assert.equal(fieldsProblem({ amount: '', unit: '', item: '\u0085 ' }), 'Enter an item.');
  assert.deepEqual(add(EMPTY, recipe('R', ['1', '', '\u0085'])).list, EMPTY);
});

test('each of the characters the API counts as blank is blank here', () => {
  // All that char.IsWhiteSpace is true for in .NET 11.
  const blank = [
    0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
    0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  ];
  const problem = (...codes) => fieldsProblem({ amount: '', unit: '', item: String.fromCharCode(...codes) });
  for (const code of blank) assert.equal(problem(code), 'Enter an item.', code.toString(16));
  assert.equal(problem(...blank), 'Enter an item.');
  // Not white space for .NET, so the API accepts them.
  for (const code of [0x1c, 0x1d, 0x1e, 0x1f]) assert.equal(problem(code), null, code.toString(16));
});

test('the copied text has what is still to buy, combined, one item a line', () => {
  const items = [
    line('a', { amount: '2', unit: 'lb', item: 'beef' }),
    line('b', { checked: true }),
    line('c', { item: 'two\nlines' }),
    line('d', { amount: '1', unit: 'lb', item: 'beef' }),
  ];
  assert.equal(listAsText({ items }), '- 3 lb beef\n- two lines');
});
