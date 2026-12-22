// Amounts on the shopping list that are easy to get wrong without a word: one named without a
// number, a second one in the unit, and one rounded before it is added up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeId } from '../src/utils/format.ts';
import { addRecipesToList, shoppingRows } from '../src/utils/shoppingList.ts';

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
