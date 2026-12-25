// Amounts on the shopping list that are easy to get wrong without a word: one named without a
// number, a second one in the unit, and one rounded before it is added up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeId } from '../src/utils/format.ts';
import { addRecipesToList, listAsText, shoppingRows } from '../src/utils/shoppingList.ts';
import { itemText } from '../src/utils/shoppingText.ts';

const recipe = (title, [amount, unit, item]) => ({ id: title, title, ingredients: [{ id: 'i', amount, unit, item }] });
/** The list on screen after adding the row once for each factor, one recipe at a time. */
function shown(row, ...factors) {
  const list = factors.reduce(
    (current, factor, i) => addRecipesToList(current, [{ recipe: recipe(`R${i}`, row), factor }], makeId()).list,
    { items: [] }
  );
  return shoppingRows(list).map(({ item }) => [item.amount, item.unit, item.item].filter(Boolean).join(' '));
}
/** The same with both recipes added at once. */
function together(row, factor) {
  const additions = ['A', 'B'].map((title) => ({ recipe: recipe(title, row), factor }));
  return shoppingRows(addRecipesToList({ items: [] }, additions, makeId()).list).map(({ item }) => [item.amount, item.unit, item.item].filter(Boolean).join(' '));
}

test('an amount named without a number is never counted once for two recipes', () => {
  for (const item of ['bunch of coriander', 'tin of tomatoes', 'clove of garlic', 'large handful of spinach', 'pair of duck breasts', 'thirteen eggs', 'a bunch of coriander', 'package cream cheese', 'pound ground beef']) {
    assert.deepEqual(shown(['', '', item], 1, 1), [item, item], item);
    assert.deepEqual(together(['', '', item], 1), [item, item], item);
    assert.deepEqual(shown(['', '', item], 2), [`2 x ${item}`], item);
  }
  assert.deepEqual(shown(['', 'bunch', 'parsley'], 2), ['2 x bunch parsley']);
  for (const item of ['salt', 'cream of tartar', 'salt to taste']) {
    assert.deepEqual(shown(['', '', item], 1, 1), [item], item);
    assert.deepEqual(shown(['', '', item], 2), [item], item);
  }
});

test('a second amount in the unit is not doubled as if it were none', () => {
  for (const unit of ['1/2 cups', 'cup plus 2 tbsp', 'to 2 tbsp', 'cup (120 g)', 'cup and a half', 'to 2-inch piece']) {
    const written = `1 ${unit} flour`;
    assert.deepEqual(shown(['1', unit, 'flour'], 1, 1), [written, written], unit);
    assert.deepEqual(together(['1', unit, 'flour'], 1), [written, written], unit);
    assert.deepEqual(shown(['1', unit, 'flour'], 2), [`2 x ${written}`], unit);
  }
  // Without a unit, the item goes on with the number, or is a size: no telling, so never made one amount.
  for (const [amount, item] of [['1', '1/2 cups flour'], ['4', '1/4 lb burgers']]) {
    const written = `${amount} ${item}`;
    assert.deepEqual(shown([amount, '', item], 1, 1), [written, written], written);
    assert.deepEqual(shown([amount, '', item], 2), [`2 x ${written}`], written);
  }
  for (const unit of ['(14 oz) can', 'x 400 g cans']) {
    assert.deepEqual(shown(['1', unit, 'tomatoes'], 1, 1), [`2 ${unit} tomatoes`], unit);
    assert.deepEqual(shown(['1', unit, 'tomatoes'], 2), [`2 ${unit} tomatoes`], unit);
  }
});

/** What the screen, Copy and Print say, for what is stored. */
const READ = [
  [['3.04', '', 'large eggs'], '3 large eggs'],
  [['1.52', 'tsp', 'vanilla'], '1 1/2 tsp vanilla'],
  [['1.44', 'tsp', 'baking soda'], 'about 1 1/2 tsp baking soda'],
  [['0.0417', 'tsp', 'cinnamon'], 'less than 1/8 tsp cinnamon'],
  [['1.11', 'cans', 'beans'], 'about 1 can beans'],
  [['2.22', 'cans', 'beans'], '2 1/4 cans beans'],
  [['2.81', 'tsp', 'baking soda'], 'about 1 tbsp baking soda'],
  [['2.08 to 3 1/8', 'cups', 'Rice Chex'], 'about 2 to 3 cups Rice Chex'],
  [['2.08-3 1/8', 'cloves', 'garlic'], 'about 2-3 cloves garlic'],
  [['1.4-2.1', 'tbsp', 'oil'], '4 1/4-6 1/3 tsp oil'],
  [['33 1/3', 'g', 'butter'], '33 g butter'],
  [['187 1/2', 'g', 'flour'], '188 g flour'],
  [['83 1/3', 'ml', 'milk'], '83 ml milk'],
  // More than one of what the recipe names one of.
  [['3', 'large', 'egg'], '3 large eggs'],
  [['1.04', 'large', 'egg'], 'about 1 large egg'],
  [['2', 'small', 'jalapeño, seeded'], '2 small jalapeños, seeded'],
  [['2', 'CUP', 'flour'], '2 CUP flour'],
  [['2', '', 'red bell pepper, sliced'], '2 red bell peppers, sliced'],
  [['2', '', 'English cucumber, chopped'], '2 English cucumbers, chopped'],
  [['2', '', 'orange, thinly sliced'], '2 oranges, thinly sliced'],
  [['2', '', 'egg yolk'], '2 egg yolks'],
  [['2', 'large', 'yellow onion, diced'], '2 large yellow onions, diced'],
  [['2', 'small can', 'evaporated milk'], '2 small cans evaporated milk'],
  [['2', 'medium jar', 'pimentos'], '2 medium jars pimentos'],
  [['2', '(16 oz) can', 'beans'], '2 (16 oz) cans beans'],
  [['2', 'stick', 'butter'], '2 sticks butter'],
  [['2', 'cups', 'egg'], '2 cups egg'],
  // Something else is counted, or it is already more than one.
  [['4', '', 'wedges lemon'], '4 wedges lemon'],
  [['8', '', 'wedges of lemon'], '8 wedges of lemon'],
  [['2', '', 'cream of potato'], '2 cream of potato'],
  [['2', '', 'eggs'], '2 eggs'],
  [['1-2', '', 'egg'], '1-2 egg'],
  [['2', '', 'eggplant'], '2 eggplant'],
  [['1', '', 'eggs'], '1 egg'],
  [['1', 'Fillets', 'salmon'], '1 Fillet salmon'],
  [['2', 'bunch', 'broccolini'], '2 bunches broccolini'],
  [['2', 'can (10.5 oz)', 'soup'], '2 cans (10.5 oz) soup'],
  // Fractions that no spoon has, and more teaspoons than anybody counts.
  [['1 1/6', 'tsp', 'garlic powder'], 'about 1 1/4 tsp garlic powder'],
  [['1 1/16', 'tsp', 'baking soda'], 'about 1 tsp baking soda'],
  [['1 1/3 cups + 3 1/2 tsp', '', 'flour'], '1 1/3 cups + 1 tbsp flour'],
  [['3/4 cup + 10 tsp', '', 'butter'], '3/4 cup + 3 1/2 tbsp butter'],
  [['1/2 cup + 4 tsp', '', 'butter'], 'about 1/2 cup + 1 1/2 tbsp butter'],
  [['2 cups + 11 1/2 tsp', '', 'picante sauce'], '2 1/4 cups picante sauce'],
  [['3/4 cup + 11 1/2 tsp', '', 'flour'], '1 cup flour'],
  [['1/2 cup + 2 2/3 tsp', '', 'picante sauce'], '1/2 cup + 1 tbsp picante sauce'],
  [['2 1/3 cups + 2 3/4 tsp', '', 'flour'], '2 1/3 cups + 1 tbsp flour'],
  [['2 1/3 cups + 2 1/4 tsp', '', 'flour'], '2 1/3 cups + 1 tbsp flour'],
  [['2 1/3 cups + 1/2 tsp', '', 'flour'], '2 1/3 cups flour'],
  [['2 tbsp + 1/8 tsp', '', 'cinnamon'], 'about 2 tbsp cinnamon'],
  [['1 cup + 2 tsp', '', 'butter'], '1 cup + 2 tsp butter'],
  // Typed by the user: more than the list ever writes.
  [['1 cup + 24 tsp', '', 'flour'], '1 cup + 24 tsp flour'],
  [['1/3 cup + 12 tsp', '', 'flour'], '1/3 cup + 12 tsp flour'],
  [['1/4 cup + 5 tsp', '', 'butter'], '5 tbsp + 2 tsp butter'],
  // A spoon or a scale can measure these.
  [['1.5', 'tbsp', 'harissa'], '1.5 tbsp harissa'],
  [['2.3', 'lb', 'beef'], '2.3 lb beef'],
  [['1.27', 'kg', 'flour'], '1.27 kg flour'],
  [['10.7', 'oz can', 'soup'], '10.7 oz can soup'],
  [['1.8', 'oz packet', 'yeast'], '1.8 oz packet yeast'],
  [['2-3', 'cloves', 'garlic'], '2-3 cloves garlic'],
  [['1 cup + 1 tsp', '', 'milk'], '1 cup + 1 tsp milk'],
];

test('a stored total is shown as a cook can measure it, and what the user added as typed', () => {
  for (const [[amount, unit, item], text] of READ) {
    const stored = { id: 'a', amount, unit, item, checked: false, sources: ['Cake'] };
    assert.equal(itemText(stored), text);
    assert.equal(listAsText({ items: [stored] }), `- ${text}`);
    assert.equal(itemText({ ...stored, sources: [] }), [amount, unit, item].filter(Boolean).join(' '));
  }
});

test('what is shown rounded is still added up exactly', () => {
  // Four times what is shown as 3/4 would be the same 3, so the stored total is checked too.
  const row = ['1', '', 'eggs'];
  const once = addRecipesToList({ items: [] }, [{ recipe: recipe('A', row), factor: 0.76 }], makeId()).list;
  const all = [1, 2, 3].reduce((list) => addRecipesToList(list, [{ recipe: recipe('A', row), factor: 0.76 }], makeId()).list, once);
  assert.equal(listAsText(once), '- 3/4 eggs');
  assert.equal(shoppingRows(all)[0].item.amount, '3.04');
  assert.equal(listAsText(all), '- 3 eggs');
});

test('a scaled amount is stored exactly when it can be, so that adding up starts from the right one', () => {
  const butter = ['1/4', 'cup', 'butter'];
  assert.deepEqual(shown(butter, 5 / 4), ['5 tbsp butter']);
  // Both are 10 tbsp. Added one by one, the stored lines are in spoons, and a total has no larger unit than its lines.
  assert.deepEqual(shown(butter, 5 / 4, 5 / 4), ['10 tbsp butter']);
  assert.deepEqual(together(butter, 5 / 4), ['1/2 cup + 2 tbsp butter']);
  assert.deepEqual(shown(butter, 1 / 3), ['1 tbsp + 1 tsp butter']);
  // What the recipe window shows exactly stays as it shows it.
  assert.deepEqual(shown(['5', 'tbsp', 'oil'], 2), ['10 tbsp oil']);
  assert.deepEqual(shown(['1', 'kg', 'flour'], 1 / 2), ['1/2 kg flour']);
  assert.deepEqual(shown(['2-3', 'cloves', 'garlic'], 2), ['4-6 cloves garlic']);
});
