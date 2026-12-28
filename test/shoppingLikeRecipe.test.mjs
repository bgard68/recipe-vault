// An amount on the shopping list that comes from one recipe is said in the recipe window's words:
// '2 tsp butter' in both, not '2/3 tbsp butter' on the list. Checked for every demo recipe, alone on an
// empty list, at 1 to 24 servings. Rows that cannot say the same are named in DIFFERS_BY_DESIGN, each
// with its reason and with what holds for it in its place, so that no other difference hides there.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { IngredientChecklist } from '../src/components/IngredientChecklist.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { ingredientForCooking } from '../src/utils/cookingAmounts.ts';
import { makeId } from '../src/utils/format.ts';
import { addRecipesToList, listAsText, shoppingRows } from '../src/utils/shoppingList.ts';
import { itemText, shownItem } from '../src/utils/shoppingText.ts';
import { readTotal, readUnit } from '../src/utils/shoppingUnits.ts';

afterEach(cleanup);

const oneLine = (...parts) => parts.filter(Boolean).join(' ').trim().split(/\s+/).join(' ');

/** The recipe window's rows at `servings`, read from the screen as cookingAmounts.test.mjs reads them. */
function windowRows(recipe, servings) {
  const { id, ingredients } = recipe;
  render(h(IngredientChecklist, { recipeId: id, ingredients, recipeServings: recipe.servings, servings, onResetServings: () => {} }));
  const texts = [...document.querySelectorAll('.ingredient-checklist li')].map((li) => oneLine(li.textContent));
  cleanup();
  return texts;
}

/** The factor that useKitchen adds a recipe with, and the window scales by. */
const factorFor = (recipe, servings) => (recipe.servings > 0 ? servings / recipe.servings : 1);

/** The stored lines after the recipe alone is added for `servings`. */
function listItems(recipe, servings) {
  const { list } = addRecipesToList({ items: [] }, [{ recipe, factor: factorFor(recipe, servings) }], makeId());
  return shoppingRows(list).map(({ item }) => item);
}

/** What an amount on screen comes to, in its system's smallest unit, and the remark before it. */
function reading({ amount, unit }) {
  const [, remark = '', text] = /^(about |less than )?(.*)$/.exec(amount);
  return { remark, total: readTotal(text, unit).total };
}

/** What a stored line comes to, in its system's smallest unit. */
const storedTotal = ({ amount, unit }) => readTotal(amount, unit).total;

/** What the window says of a recipe that is written as the line is stored: its amount, in its first unit. */
function windowOfStored({ amount, unit, item }) {
  const { total, units } = readTotal(amount, unit);
  const known = units[0].known;
  const again = ingredientForCooking({ amount: '1', unit: known?.name ?? unit, item }, total / (known?.size ?? 1));
  return oneLine(again.amount, again.unit, again.item);
}

/**
 * The rows where the list and the window differ. `is` names the rows, `holds` is what is true of them in
 * place of the same words. The first two are meant to differ. The third cannot say the same from what a
 * line holds; whether a line should hold more is the owner's to decide.
 */
const DIFFERS_BY_DESIGN = [
  {
    // '1 1/2 lb chicken breasts (3 cups shredded)' names a second amount. The window scales the first and
    // says '(other amounts not scaled)'. A list line is stored and added to, so a half-scaled one would be
    // wrong without saying so: it keeps the row as written and says how often, '1/2 x 1 1/2 lb ...'.
    name: 'not multiplied',
    is: ({ cooked }) => cooked.unscaled,
    holds: ({ listed, written, window }) => /^[\d ./]+ x /.test(listed) && listed.endsWith(` x ${written}`) && window.endsWith('not scaled)'),
  },
  {
    // What the list has no fraction for is stored as near as it writes: 7/24 as '0.29', 4 4/15 oz as
    // '4 1/4 oz', never 1% off. Between two marks that decides: 'about 1/4' from 0.29 and '4 1/4 oz', where
    // the window has 'about 1/3' from 7/24 and '4 1/3 oz'. The list says what the window says of the stored
    // amount.
    name: 'rounded when stored',
    is: ({ stored, exact }) => exact !== null && Math.abs(storedTotal(stored) - exact) > exact * 1e-6,
    holds: ({ listed, stored, exact }) => Math.abs(storedTotal(stored) - exact) <= exact * 0.01 && listed === windowOfStored(stored),
  },
  {
    // 23/24 tbsp is stored as what it comes to exactly, '2 7/8 tsp', and 23/96 cup as '3 tbsp + 2 1/2 tsp'.
    // A line does not hold the unit its recipe has, so the list says what the window says of a recipe in the
    // stored unit: 'about 3 tsp' and 'about 4 tbsp', where the window has 'about 1 tbsp' and 'about 1/4 cup'.
    name: 'stored in a smaller unit',
    is({ ingredient, stored }) {
      const written = readUnit(ingredient.unit).known;
      const kept = readTotal(stored.amount, stored.unit).units[0].known;
      return Boolean(written && kept && kept.system === written.system && kept.size < written.size);
    },
    holds: ({ listed, stored }) => listed === windowOfStored(stored),
  },
];

/** Every row of every demo recipe at 1 to 24 servings, as both say it. */
function* demoRows() {
  for (const recipe of DEMO_RECIPES) {
    for (let servings = 1; servings <= 24; servings++) {
      const shown = windowRows(recipe, servings);
      const items = listItems(recipe, servings);
      const factor = factorFor(recipe, servings);
      const rows = recipe.ingredients.map((ingredient, at) => {
        const { total } = readTotal(ingredient.amount, ingredient.unit);
        return {
          at: `${recipe.id} ${recipe.servings}->${servings}`,
          ingredient,
          written: oneLine(ingredient.amount, ingredient.unit, ingredient.item),
          window: shown[at],
          cooked: ingredientForCooking(ingredient, factor),
          stored: items[at],
          listed: items[at] && itemText(items[at]),
          exact: total === null ? null : total * factor,
        };
      });
      yield { at: `${recipe.id} ${recipe.servings}->${servings}`, lines: items.length, rows };
    }
  }
}

test('a recipe alone on the list has each amount in the words of the recipe window, at 1 to 24 servings', (t) => {
  const wrong = [];
  const notALineEach = [];
  const counts = { same: 0, ...Object.fromEntries(DIFFERS_BY_DESIGN.map(({ name }) => [name, 0])) };
  for (const { at, lines, rows } of demoRows()) {
    // Two rows of one recipe added up, or one left out, are no single ingredient's amount. No demo recipe has
    // them at this time; when one does, compare its other lines here and do not skip the recipe.
    if (lines !== rows.length) {
      notALineEach.push(at);
      continue;
    }
    for (const row of rows) {
      if (row.listed === row.window) {
        counts.same++;
        continue;
      }
      const design = DIFFERS_BY_DESIGN.find(({ is }) => is(row));
      if (design?.holds(row)) counts[design.name]++;
      else wrong.push([row.at, design?.name ?? 'no reason to differ', `window: ${row.window}`, `list: ${row.listed}`, `stored: ${row.stored.amount} ${row.stored.unit}`]);
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(notALineEach, []);
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} rows`);
  assert.ok(counts.same > 0);
});

test('what the list says of a recipe is near the exact amount or says that it is not', () => {
  // The limits of cookingAmounts.test.mjs, for the list: 2% without a word, and never nothing.
  const wrong = [];
  for (const { rows } of demoRows()) {
    for (const { at, stored, exact, cooked } of rows) {
      if (!stored || exact === null || cooked.unscaled) continue;
      const { remark, total } = reading(shownItem(stored));
      const share = total === null ? Infinity : Math.abs(total - exact) / exact;
      const fine = total > 0 && (remark === 'less than ' ? exact < total : share <= (remark ? 0.4 : 0.0201));
      if (!fine) wrong.push([at, itemText(stored), exact]);
    }
  }
  assert.deepEqual(wrong.slice(0, 10), []);
});

test('a third of a tablespoon and an eighth of a cup are in spoons on the list too, and stored as they were', () => {
  // Reported on 2026-12-25: at 1, 3 and 7 servings the list had '2/3 tbsp butter', '1/8 cup all-purpose
  // flour' and '4 2/3 tbsp butter', where the recipe window has what is expected here.
  const ingredients = [
    { id: 'a', amount: '4', unit: 'tbsp', item: 'butter' },
    { id: 'b', amount: '1/4', unit: 'cup', item: 'all-purpose flour' },
  ];
  const soup = { id: 'soup', title: 'Soup', servings: 6, ingredients };
  const expected = [
    [1, ['2 tsp butter', '2 tsp all-purpose flour'], [['2/3', 'tbsp'], ['2', 'tsp']]],
    [3, ['2 tbsp butter', '2 tbsp all-purpose flour'], [['2', 'tbsp'], ['1/8', 'cup']]],
    [7, ['4 tbsp + 2 tsp butter', '1/4 cup + 2 tsp all-purpose flour'], [['4 2/3', 'tbsp'], ['1/4 cup + 2 tsp', '']]],
  ];
  for (const [servings, texts, stored] of expected) {
    const items = listItems(soup, servings);
    assert.deepEqual(items.map(itemText), texts, `at ${servings}`);
    assert.deepEqual(windowRows(soup, servings), texts, `the window at ${servings}`);
    // The exact amount is what is stored, for the edit form and for the next recipe.
    assert.deepEqual(items.map(({ amount, unit }) => [amount, unit]), stored, `stored at ${servings}`);
    // The same typed by the user stays as typed.
    assert.deepEqual(items.map((item) => itemText({ ...item, sources: [] })), stored.map(([amount, unit], i) => oneLine(amount, unit, ingredients[i].item)));
  }
});

test('weights, totals in two parts and three teaspoons are in the words of the window too, and stored as they were', () => {
  // The list had '3/8 lb', '0.2 lb', '1 lb 3 1/2 oz', '1 1/3 cups + 1 tbsp' and 'about 1 tbsp' for the
  // first five. Each row: the ingredient, the recipe's servings, the servings, what both say, what is stored.
  const expected = [
    [['1', 'lb', 'ground beef'], 8, 3, '6 oz ground beef', ['3/8', 'lb']],
    [['1', 'lb', 'ground beef'], 5, 1, '3 1/4 oz ground beef', ['0.2', 'lb']],
    [['1', 'lb', 'ground beef'], 32, 39, 'about 1 1/4 lb ground beef', ['1 lb 3 1/2 oz', '']],
    [['1', 'cup', 'flour'], 32, 45, 'about 1 1/2 cups flour', ['1 1/3 cups + 3 1/2 tsp', '']],
    [['1', 'tsp', 'baking soda'], 100, 281, 'about 3 tsp baking soda', ['2.81', 'tsp']],
    [['1', 'tsp', 'baking soda'], 8, 23, 'about 3 tsp baking soda', ['2 7/8', 'tsp']],
    [['1', 'oz', 'cheddar'], 8, 15, 'about 2 oz cheddar', ['1 7/8', 'oz']],
    [['1', 'cup', 'flour'], 48, 97, '2 cups flour', ['2 cups + 1 tsp', '']],
    // What is whole in both parts stays in both.
    [['1', 'lb', 'ground beef'], 16, 19, '1 lb 3 oz ground beef', ['1 3/16', 'lb']],
    // Kilograms and liters go by their marks as pounds do.
    [['1', 'kg', 'flour'], 8, 3, '375 g flour', ['3/8', 'kg']],
    [['1', 'l', 'milk'], 3, 1, '333 ml milk', ['1/3', 'l']],
  ];
  for (const [[amount, unit, item], recipeServings, servings, text, stored] of expected) {
    const recipe = { id: 'r', title: 'R', servings: recipeServings, ingredients: [{ id: 'a', amount, unit, item }] };
    const [line] = listItems(recipe, servings);
    const at = `${amount} ${unit} at ${servings} of ${recipeServings}`;
    assert.equal(itemText(line), text, at);
    assert.deepEqual(windowRows(recipe, servings), [text], `the window, ${at}`);
    // The exact amount is what is stored, for the edit form and for the next recipe.
    assert.deepEqual([line.amount, line.unit], stored, `stored, ${at}`);
    // The same typed by the user stays as typed.
    assert.equal(itemText({ ...line, sources: [] }), oneLine(...stored, item), `typed, ${at}`);
  }
  // A second part that the list never writes was typed over a recipe's amount, and stays.
  for (const amount of ['1 lb 16 oz', '1 tbsp + 3 tsp', '1 cup + 12 tsp', '1 kg 200 g']) {
    assert.equal(itemText({ id: 'a', amount, unit: '', item: 'thing', checked: false, sources: ['R'] }), `${amount} thing`);
  }
});

test('what is now said as the window says it is still added up from the stored amount', () => {
  const cake = { id: 'cake', title: 'Cake', servings: 8, ingredients: [{ id: 'a', amount: '1', unit: 'large', item: 'egg' }] };
  const [egg] = listItems(cake, 3);
  assert.equal(itemText(egg), 'about 1/3 large egg');
  assert.deepEqual(windowRows(cake, 3), ['about 1/3 large egg']);
  assert.deepEqual([egg.amount, egg.unit], ['3/8', 'large']);
  // Twice 3/8, not twice the third that is shown.
  const twice = [1, 2].reduce((list) => addRecipesToList(list, [{ recipe: cake, factor: 3 / 8 }], makeId()).list, { items: [] });
  assert.equal(shoppingRows(twice)[0].item.amount, '3/4');
  assert.equal(listAsText(twice), '- 3/4 large egg');
});
