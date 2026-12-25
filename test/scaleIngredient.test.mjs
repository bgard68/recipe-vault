// Scaling an ingredient to other servings. A wrong number is worse than none: an amount is never
// far from the true one, and what is not scaled is said not to be.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatQuantity, parseQuantity } from '../src/utils/format.ts';
import { scaleAmount, scaleIngredient } from '../src/utils/scaleIngredient.ts';

/** What a shown quantity is worth, or NaN. */
const worth = (shown) => parseQuantity(shown) ?? NaN;

test('a scaled amount is within 2% of the true one, for every common amount and every servings change', () => {
  const parts = ['1/16', '1/8', '3/16', '1/6', '1/5', '1/4', '1/3', '3/8', '2/5', '1/2', '3/5', '5/8', '2/3', '3/4', '4/5', '5/6', '7/8'];
  const amounts = [
    ...parts,
    ...[1, 2, 3, 4, 7, 10].flatMap((whole) => [String(whole), ...parts.map((part) => `${whole} ${part}`)]),
    '0.1', '0.25', '0.3', '0.75', '1.2', '1.4', '2.5', '12', '15', '28', '50', '85', '113', '240', '250', '454', '750', '1000',
  ];
  const wrong = [];
  // The stepper offers 1 to 100 servings; recipes for up to 12 cover the usual factors.
  for (let from = 1; from <= 12; from++) {
    for (let to = 1; to <= 100; to++) {
      if (from === to) continue;
      for (const amount of amounts) {
        const exact = (worth(amount) * to) / from;
        const shown = scaleAmount(amount, to / from);
        if (!(Math.abs(worth(shown) - exact) <= exact * 0.0201)) wrong.push([amount, `${to}/${from}`, shown, exact]);
      }
    }
  }
  assert.deepEqual(wrong.slice(0, 10), []);
});

test('fractions a cook measures with are shown as fractions, the rest as decimals', () => {
  const cases = [
    ['3/16', 2, '3/8'], ['3/4', 0.5, '3/8'], ['1 1/4', 0.5, '5/8'], ['1 3/4', 0.5, '7/8'], ['1/8', 0.5, '1/16'], ['3/8', 0.5, '3/16'],
    ['1/4', 2 / 3, '1/6'], ['1 2/3', 0.5, '5/6'], ['1/3', 2, '2/3'], ['1/3', 3, '1'], ['2/3', 1.5, '1'], ['1 1/2', 2, '3'], ['1/2', 5, '2 1/2'],
    ['1.35', 2, '2.7'], ['0.03', 1.5, '0.045'], ['1/16', 0.5, '0.031'], ['240', 1.5, '360'],
  ];
  for (const [amount, factor, shown] of cases) assert.equal(scaleAmount(amount, factor), shown, `${amount} x ${factor}`);
  assert.equal(formatQuantity(0), '0');
  assert.equal(formatQuantity(0.999), '1');
  assert.equal(formatQuantity(240.4), '240.4');
  // No amount becomes one that cannot be shown.
  const endless = '9'.repeat(400);
  assert.equal(scaleAmount(endless, 2), endless);
});

const row = (amount, unit, item) => ({ amount, unit, item });

test('a second measure is scaled when it is certainly the same amount', () => {
  const cases = [
    [row('1', 'cup', '(240 ml) milk'), '2', '(480 ml) milk'],
    [row('2', 'cups', '(480ml) milk'), '4', '(960ml) milk'],
    [row('1', 'cup', 'milk (240 ml)'), '2', 'milk (480 ml)'],
    [row('8', 'oz', '(about 225 g) butter'), '16', '(about 450 g) butter'],
    [row('60', 'ml', '(2 fl oz) gin'), '120', '(4 fl oz) gin'],
    [row('6', 'cups', '(1.4 L) broth'), '12', '(2.8 L) broth'],
    [row('4', 'tbsp', '(1/4 cup) oil'), '8', '(1/2 cup) oil'],
    // Weight against volume: with one or a part of one there is only one way to read it.
    [row('1', 'cup', 'flour (120 g)'), '2', 'flour (240 g)'],
    [row('1 1/2', 'cups', '(150 g) crumbs'), '3', '(300 g) crumbs'],
    // 85 g in every tablespoon is impossible, so it is the weight of all six.
    [row('6', 'tablespoons', '(85 g) butter, melted'), '12', '(170 g) butter, melted'],
  ];
  for (const [ingredient, amount, item] of cases) {
    assert.deepEqual(scaleIngredient(ingredient, 2), { amount, item, unscaled: false }, ingredient.item);
  }
});

test('a second measure that may mean something else keeps its text and is said not to be scaled', () => {
  const cases = [
    row('14', 'g', 'yeast (1 sachet)'),
    row('2', 'cups', '(240 ml) milk'), // 240 ml each
    row('2', 'cups', '(240 g) sugar'), // each or in all
    row('1', 'lb', '(1 kg) beef'), // the two do not agree
    row('1', 'cup', '(500 g) honey'), // nor do these
    row('1', 'cup', '(2 sticks/226g) butter'),
    row('1', 'cup', '(1,000 g) flour'),
    row('1', 'cup', '(100 to 120 g) flour'),
    row('1', 'cup', 'rice and beans (100 g)'),
    row('1', 'tsp', 'cornstarch mixed with 1 tablespoon water'),
    row('1', 'stick', '(4 oz) butter'),
    row('1', '', 'onion (200 g)'),
    row('1', 'cup', 'juice (from \u00BD lime)'),
  ];
  for (const ingredient of cases) {
    const { item, unscaled } = scaleIngredient(ingredient, 2);
    assert.deepEqual([item, unscaled], [ingredient.item, true], ingredient.item);
  }
});

test('an amount that cannot be scaled is said not to be, and its second measure stays with it', () => {
  for (const ingredient of [
    row('', '', '1 cup plus 2 tbsp flour'),
    row('', '', 'about 2 cups flour'),
    row('', '', 'half a lemon'),
    row('\u00BD', 'cup', 'sugar'),
    row('1 cup', '', '(240 ml) milk'),
    row('one', '', 'egg'),
  ]) {
    assert.deepEqual(scaleIngredient(ingredient, 2), { amount: ingredient.amount, item: ingredient.item, unscaled: true }, ingredient.item);
  }
});

test('numbers that stay right at any servings need no remark', () => {
  for (const ingredient of [
    row('1', '', '(14 oz) can tomatoes'), row('1', '', '14-oz can tomatoes'), row('2', '', '400g tins chickpeas'), row('2', '', 'x 400 g tins chickpeas'),
    row('1', '', '12-inch tortilla'), row('1', 'cup', '2% milk'), row('1', 'lb', '80/20 ground beef'), row('500', 'g', '00 flour'),
    row('4', '', 'scallions, cut into 1-inch pieces'), row('', '', '2% milk, a splash'), row('', '', 'Salt, to taste'),
    row('to taste', '', 'salt'), row('2', 'cups', 'flour, plus more for dusting'),
  ]) {
    const { item, unscaled } = scaleIngredient(ingredient, 2);
    assert.deepEqual([item, unscaled], [ingredient.item, false], ingredient.item);
  }
});

test('the size of one package or piece stays right wherever it is written', () => {
  for (const ingredient of [
    row('1', 'can (10.5 oz)', 'cream of mushroom soup'), row('1', 'large can (28 oz)', 'tomatoes'), row('2', 'cans (400g)', 'beans'),
    row('2', 'fillets', 'salmon (6 oz each)'), row('4', '', 'chicken breasts (about 8 oz each)'),
  ]) {
    const { item, unscaled } = scaleIngredient(ingredient, 2);
    assert.deepEqual([item, unscaled], [ingredient.item, false], `${ingredient.unit} ${ingredient.item}`);
  }
  // Not the size of one: these are another amount, or another thing.
  for (const ingredient of [
    row('1', 'can (10.5 oz)', 'soup plus 1 cup water'), row('1', 'can (10.5 oz) plus 2 tbsp', 'soup'), row('1', 'cup (240 ml)', 'milk'),
    row('2', 'fillets', 'salmon (12 oz)'), row('1 1/2', 'lb', 'chicken breasts (3 cups shredded)'),
  ]) {
    assert.equal(scaleIngredient(ingredient, 2).unscaled, true, `${ingredient.unit} ${ingredient.item}`);
  }
});

test('a row whose whole amount is in its text is said not to be scaled', () => {
  for (const item of [
    '12-inch tortilla', '1-inch piece ginger', '5cm piece ginger, grated', '1 1/2-inch piece ginger', 'an onion', 'A lemon', 'Juice of a lemon', 'zest from an orange',
    'salt and a lemon',
  ]) {
    assert.deepEqual(scaleIngredient(row('', '', item), 2), { amount: '', item, unscaled: true }, item);
  }
  for (const item of ['Salt, to taste', '2% milk, a splash', 'Oil for frying', 'Sage leaves']) {
    assert.equal(scaleIngredient(row('', '', item), 2).unscaled, false, item);
  }
});

test('an amount named without a number is said not to be scaled', () => {
  for (const item of [
    'bunch of coriander', 'tin of tomatoes', 'clove of garlic', 'large handful of spinach', 'pair of duck breasts', 'thirteen eggs', 'Twenty-five prawns', 'knob of butter',
    'wheel of brie', 'basil, handful of leaves', 'bunch coriander', 'small handful spinach', 'cloves garlic, crushed', 'tablespoon oil', 'several onions', 'few sprigs thyme',
    'package cream cheese', 'bottle red wine', 'box pasta', 'block tofu', 'pint cherry tomatoes', 'pound ground beef', 'loaves bread', 'heart of romaine',
  ]) {
    assert.deepEqual(scaleIngredient(row('', '', item), 2), { amount: '', item, unscaled: true }, item);
  }
  for (const ingredient of [row('', 'bunch', 'parsley'), row('', 'wedge', 'lemon'), row('bunch', '', 'parsley'), row('', '1/2 cup', 'flour')]) {
    assert.equal(scaleIngredient(ingredient, 2).unscaled, true, JSON.stringify(ingredient));
  }
  for (const item of [
    'salt', 'cream of tartar', 'hearts of palm', 'oil of your choice', 'cloves', 'cloves, ground', 'ground cloves', 'canned tomatoes', 'butter instead of oil', 'pound cake',
    'hundreds and thousands', 'bicarbonate of soda', 'balsamic vinegar of Modena', 'clove oil', 'head cheese', 'boxed pasta',
  ]) {
    assert.equal(scaleIngredient(row('', '', item), 2).unscaled, false, item);
  }
  assert.equal(scaleIngredient(row('', 'to taste', 'salt'), 2).unscaled, false);
});

test('a second amount in the unit is never passed over', () => {
  // The unit goes on with the number, so the amount alone is only part of one.
  for (const unit of ['1/2 cups', '\u00BD cups', 'to 2 tbsp', 'or 2 tbsp', '-2 tbsp', 'and a half cups', '1/2-inch piece', 'to 2-inch piece', 'or 2-inch piece', '2 cups', '%']) {
    assert.deepEqual(scaleIngredient(row('1', unit, 'flour'), 2), { amount: '1', item: 'flour', unscaled: true }, unit);
  }
  for (const unit of ['cup plus 2 tbsp', 'cup + 2 tbsp', 'cup (120 g)', 'cup/240 ml', 'cup plus a tbsp', 'cup and two tbsp', 'cup \u00BD']) {
    assert.deepEqual(scaleIngredient(row('1', unit, 'flour'), 2), { amount: '2', item: 'flour', unscaled: true }, unit);
  }
  // Sizes stay right when the packages are counted.
  for (const [unit, item] of [
    ['(14 oz) can', 'tomatoes'], ['14-oz cans', 'tomatoes'], ['x 400 g cans', 'tomatoes'], ['(14 oz)', 'can tomatoes'], ['x 400 g', 'tins chickpeas'], ['large (28 oz) can', 'tomatoes'],
    ['2-inch piece', 'ginger'], ['12-inch', 'tortilla'], ['dozen', 'eggs'], ['cups', 'flour'], ['heaped tbsp', 'flour'], ['fl. oz', 'gin'],
  ]) {
    assert.deepEqual(scaleIngredient(row('1', unit, item), 2), { amount: '2', item, unscaled: false }, unit);
  }
});

test('a second amount in words is said not to be scaled', () => {
  for (const item of [
    'flour plus two tablespoons', 'flour, plus a tablespoon for dusting', 'butter (two sticks)', 'milk or half a cup cream', 'sugar and three tbsp honey', 'broth, about four cups',
    'milk plus an egg yolk', 'half and half plus two eggs', 'and a half flour', 'milk + an egg yolk', 'milk & an egg yolk', 'milk and a yolk',
  ]) {
    assert.deepEqual(scaleIngredient(row('1', 'cup', item), 2), { amount: '2', item, unscaled: true }, item);
  }
  for (const ingredient of [
    row('1', '', 'dozen eggs'), row('4', '', 'chicken breasts, cut in half'), row('1', 'cup', 'half-and-half'), row('2', '', "duck legs a l'orange"),
    row('1', 'cup', 'stock, or a splash more'), row('1', 'cup', 'half and half'), row('2', 'tbsp', 'Half and Half, warmed'),
  ]) {
    assert.equal(scaleIngredient(ingredient, 2).unscaled, false, ingredient.item);
  }
});

test('a row saved with its amount split in two is left alone', () => {
  // The quick-paste list once kept only the first number and left the rest in the item.
  const rows = [
    ['2', '-3 cloves garlic'], ['2', '\u2013 3 cloves garlic'], ['1', 'to 2 tbsp oil'], ['1', 'or 2 lemons'], ['1', '\u00BD cups flour'], ['1', '\u2153 cups flour'],
    ['1', '-inch piece ginger'], ['1', '" piece ginger'], ['2', '% milk'], ['1', ',000 g flour'], ['1', '.250 kg flour'], ['1', '\u20442 cup sugar'],
    ['1', 'and 1/2 cups flour'], ['1', '& 1/2 cups flour'], ['1', 'and a half cups flour'], ['1', '- 1/2 cups flour'], ['1', '/ 2 cup sugar'],
  ];
  for (const [amount, item] of rows) {
    assert.deepEqual(scaleIngredient(row(amount, '', item), 2), { amount, item, unscaled: true }, `${amount} ${item}`);
  }
  // One and a half cups, or four quarter-pound burgers: no telling which, so no number is made up.
  for (const [amount, item] of [['1', '1/2 cups flour'], ['1', '1 / 2 cups flour'], ['1', '1/2 lemon'], ['1', ' 3/4 lb beef'], ['4', '1/4 lb burgers'], ['1', '1\u20442 cups flour']]) {
    assert.deepEqual(scaleIngredient(row(amount, '', item), 2), { amount, item, unscaled: true }, `${amount} ${item}`);
  }
  for (const item of ['1/2-inch pieces ginger', '1/2 inch slices ham', '80/20 beef patties', '3/4" steaks']) {
    assert.deepEqual(scaleIngredient(row('2', '', item), 2), { amount: '4', item, unscaled: false }, item);
  }
  // Ordinary items that begin much the same.
  for (const item of ['oranges', 'toast', 'or so onions', 'tomatoes', 'andouille sausages']) {
    assert.equal(scaleIngredient(row('2', '', item), 2).amount, '4', item);
  }
});

test('where the line is drawn between the same amount and another', () => {
  const scaled = (ingredient) => {
    const { item, unscaled } = scaleIngredient(ingredient, 2);
    return [item, unscaled];
  };
  assert.deepEqual(scaled(row('1', 'cup', '(250 ml) milk')), ['(500 ml) milk', false]);
  assert.deepEqual(scaled(row('1', 'cup', '(200 ml) milk')), ['(200 ml) milk', true]);
  assert.deepEqual(scaled(row('1', 'lb', '(450 g) beef')), ['(900 g) beef', false]);
  assert.deepEqual(scaled(row('1', 'kg', '(1000 g) flour')), ['(2000 g) flour', false]);
  // The bracket is the milk's, but the eggs are still two.
  assert.deepEqual(scaled(row('1', 'cup', 'milk with 2 eggs (240 ml)')), ['milk with 2 eggs (480 ml)', true]);
  assert.deepEqual(scaled(row('1', 'cup', 'milk, warm (100 g)')), ['milk, warm (100 g)', true]);
});

test('at the recipe\'s own servings nothing changes and nothing is remarked on', () => {
  assert.deepEqual(scaleIngredient(row('14', 'g', 'yeast (1 sachet)'), 1), { amount: '14', item: 'yeast (1 sachet)', unscaled: false });
});

test('long hostile items stay fast', () => {
  for (const unit of ['9', '(', '(1', '(1 ', '1 1/', '1/', ' ', 'a', '1 cup ', '(1 cup) ', '1 g', '\u00BD', '1.', '-', '1-']) {
    const started = performance.now();
    scaleIngredient(row('1', 'cup', unit.repeat(200_000)), 2);
    const took = performance.now() - started;
    assert.ok(took < 3000, `${JSON.stringify(unit)} took ${Math.round(took)} ms`);
  }
  for (const unit of ['a ', 'an', 'plus ', 'about ', 'two ', 'plus about a ', 'of a', '- ', ' of ', 'x of ', 'large ', 'bunch ', '1/', '9', '(14 oz) can ']) {
    const started = performance.now();
    scaleIngredient(row('1', '', unit.repeat(200_000)), 2);
    scaleIngredient(row('', '', unit.repeat(200_000)), 2);
    scaleIngredient(row('1', unit.repeat(200_000), unit), 2);
    scaleIngredient(row('', unit.repeat(200_000), unit), 2);
    const took = performance.now() - started;
    assert.ok(took < 3000, `${JSON.stringify(unit)} took ${Math.round(took)} ms`);
  }
});
