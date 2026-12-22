// Amounts, times and yields as recipe pages really write them. A missing value is safe, because the
// form shows what was not found; a wrong one is not. So when an amount cannot be read in full the
// whole line stays the item, and an unclear time or yield is left out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scaleAmount } from '../src/utils/format.ts';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';

const recipe = (fields) => JSON.stringify({
  '@type': 'Recipe', name: 'Tidewater Pie', recipeIngredient: ['1 egg'], recipeInstructions: ['Mix.'], ...fields,
});
function read(input) {
  const result = parsePastedRecipe(input);
  assert.equal(result.ok, true, result.message);
  return result;
}
const rowOf = ({ draft }) => {
  const { amount, unit, item } = draft.ingredients[0];
  return [amount, unit, item];
};
const jsonRow = (line) => rowOf(read(recipe({ recipeIngredient: [line] })));
const plainRow = (line) => rowOf(read(`Pie\nIngredients\n${line}\nMethod\nMix.`));

/** [line, amount, unit, item, amount when doubled]. A bare [line] stays whole, as its own item. */
const INGREDIENTS = [
  // Fractions
  ['\u00BD cup sugar', '1/2', 'cup', 'sugar', '1'],
  ['1\u00BD cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1 \u00BD cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1\u00A0\u00BD cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['10\u00BD oz butter', '10 1/2', 'oz', 'butter', '21'],
  ['\u215B tsp cloves', '1/8', 'tsp', 'cloves', '1/4'],
  ['1\u20442 cup milk', '1/2', 'cup', 'milk', '1'],
  ['1 1\u20442 cups milk', '1 1/2', 'cups', 'milk', '3'],
  ['1\u00B9\u2044\u2082 cups milk', '1 1/2', 'cups', 'milk', '3'],
  ['1 1/2 cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1-1/2 cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1 and 1/2 cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1 & 1/2 cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1 and \u00BD cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1 and a half cups flour', '1 1/2', 'cups', 'flour', '3'],
  ['1 / 2 cup sugar', '1/2', 'cup', 'sugar', '1'],
  ['1 1 /2 cups sugar', '1 1/2', 'cups', 'sugar', '3'],
  ['1 1/ 2 cups sugar', '1 1/2', 'cups', 'sugar', '3'],
  // Ranges stay as text; scaling leaves them alone.
  ['2-3 cloves garlic', '2-3', 'cloves', 'garlic', '2-3'],
  ['2 \u2013 3 cloves garlic', '2-3', 'cloves', 'garlic', '2-3'],
  ['1 to 2 tablespoons oil', '1-2', 'tbsp', 'oil', '1-2'],
  ['1 or 2 lemons', '1-2', '', 'lemons', '1-2'],
  ['2 to 2-1/2 cups flour', '2-2 1/2', 'cups', 'flour', '2-2 1/2'],
  ['2-1/2 to 3 cups flour', '2 1/2-3', 'cups', 'flour', '2 1/2-3'],
  ['1\u00BD\u20132 cups stock', '1 1/2-2', 'cups', 'stock', '1 1/2-2'],
  ['3-4 lb chicken', '3-4', 'lb', 'chicken', '3-4'],
  // Metric
  ['250 g flour', '250', 'g', 'flour', '500'],
  ['250g flour', '250', 'g', 'flour', '500'],
  ['1.5 kg potatoes', '1.5', 'kg', 'potatoes', '3'],
  ['1,5 kg potatoes', '1.5', 'kg', 'potatoes', '3'],
  ['0,25 l milk', '0.25', 'l', 'milk', '1/2'],
  ['0.125 l cream', '0.125', 'l', 'cream', '1/4'],
  ['2 litres water', '2', 'l', 'water', '4'],
  ['1,000 g flour'],
  ['1.000 g flour'],
  ['1 000 g flour'],
  ['1,250 kg flour'],
  // Packages: the first number is how many, the second is a size.
  ['1 (14 oz) can tomatoes', '1', '', '(14 oz) can tomatoes', '2'],
  ['1 14-oz can tomatoes', '1', '', '14-oz can tomatoes', '2'],
  ['2 400g tins chickpeas', '2', '', '400g tins chickpeas', '4'],
  ['2 x 400 g tins chickpeas', '2', '', 'x 400 g tins chickpeas', '4'],
  ['1 - 14 oz can tomatoes'],
  ['1-15 oz can beans'],
  ['2 - 8 oz steaks'],
  ['1 - 28 oz tomatoes'],
  ['1 12-inch tortilla', '1', '', '12-inch tortilla', '2'],
  ['1 2-inch piece ginger', '1', '', '2-inch piece ginger', '2'],
  // Two quantities in one line: scaling only the first would be wrong.
  ['1 cup plus 2 tbsp flour'],
  ['1 cup + 2 tablespoons flour'],
  ['1 cup and 2 tbsp flour'],
  ['1 cup (plus 2 tbsp) flour'],
  ['1 cup sugar plus 2 tbsp for dusting'],
  ['1 lb 8 oz beef'],
  ['225g/8oz butter'],
  ['1 cup / 240 ml milk'],
  ['100 g - 150 g cheese'],
  ['1 (or 2) onions'],
  ['1 cup (240 ml) milk', '1', 'cup', '(240 ml) milk', '2'],
  ['1 cup milk or 1/2 cup cream'],
  ['2 cloves garlic (or 1 tsp powder)'],
  ['4 tbsp oil / 60 ml'],
  ['2 eggs, plus 1 yolk'],
  ['2 cups flour, plus more for dusting', '2', 'cups', 'flour, plus more for dusting', '4'],
  ['1 lb 80/20 ground beef', '1', 'lb', '80/20 ground beef', '2'],
  ['500 g 00 flour', '500', 'g', '00 flour', '1000'],
  ['00 flour'],
  ['0 cups sugar'],
  ['3 .5 oz bars'],
  ['.5 oz gin'],
  // Not fractions, or not clear ones
  ['10/12 prawns'],
  ['16/20 shrimp'],
  ['3/2 cups water'],
  ['1 1/2/3 cups water'],
  ['1 \u2150 cups water'],
  // Not an amount
  ['2% milk'],
  ['1 % milk'],
  ['12-inch tortilla'],
  ['1 1/2-inch piece ginger'],
  ['7up'],
  // No number to read
  ['about 2 cups flour'],
  ['a pinch of salt'],
  ['half a lemon'],
  ['Salt, to taste'],
  // Whole numbers and other units
  ['3 eggs', '3', '', 'eggs', '6'],
  ['2 large eggs', '2', 'large', 'eggs', '4'],
  ['2 tbsp. of honey', '2', 'tbsp', 'honey', '4'],
  ['2 cups, packed, spinach', '2', 'cups', 'packed, spinach', '4'],
  ['1 cup 2% milk', '1', 'cup', '2% milk', '2'],
  ['1 dozen eggs', '1', '', 'dozen eggs', '2'],
  ['1 stick butter', '1', '', 'stick butter', '2'],
];

/** [what a page gives, minutes or undefined] */
const TIMES = [
  ['PT0M', 0], ['PT20M', 20], ['PT1H30M', 90], ['PT90M', 90], ['P0DT1H15M', 75], ['PT1,5H', 90], ['P1D', 1440],
  ['20', 20], ['20 min', 20], ['20 mins.', 20], ['about 20 minutes', 20], ['~20 minutes', 20], ['20-25 minutes', 25], ['1 to 2 hours', 120],
  ['1 hour 20 minutes', 80], ['1 hour, 20 minutes', 80], ['1 hour and 20 minutes', 80], ['1 hour & 20 minutes', 80],
  ['1 hour + 15 min', 75], ['1 hr 5 mins', 65], ['1h30', 90], ['1h 30m', 90], ['1 hr 30', 90],
  ['1\u00BD hours', 90], ['1 1/2 hrs', 90], ['1-1/2 hours', 90], ['1 and 1/2 hours', 90], ['1,5 hours', 90], ['1.5 hours', 90],
  ['half an hour', 30], ['an hour', 60], ['01:30:00', 90], ['0:45:00', 45], ['1:30 hours', 90], ['30 seconds', 1],
  ['1:30', undefined], ['01:30', undefined], ['1.30 hours', undefined], ['1 hr/20 min', undefined], ['20/25 minutes', undefined],
  ['30 min to 1 hr', undefined], ['1 5 minutes', undefined], ['1 000 minutes', undefined], ['20 minutes plus chilling', undefined],
  ['30 minutes plus 2 hours chilling', undefined], ['20 minutes per side', undefined], ['20 minutes 1 hour', undefined],
  ['1 hour 1/2', undefined], ['1 1/2', undefined], ['1.5', undefined], ['1-2', undefined], ['30 minutes or less', undefined], ['-20 minutes', undefined],
  ['overnight', undefined], ['PT', undefined], ['10 minutes 15 minutes', undefined],
];

/** [recipeYield, servings or undefined] */
const YIELDS = [
  [4, 4], ['4', 4], ['4 servings', 4], ['Serves 4', 4], ['Serves 4-6', 4], ['Serves 4 to 6 people', 4], ['serves about 8', 8],
  ['Servings: 6', 6], ['4\u20136 portions', 4], ['24 cookies', 24], ['about 24 cookies', 24], ['Makes 12 muffins', 12], ['2 dozen cookies', 24],
  ['9-inch cake, serves 10', 10], ['1 loaf (12 servings)', 12], ['Serves 12 (one 9x13 pan)', 12], ['1 (9-inch) pie, 8 slices', 8],
  ['Serves 4 as a main, 6 as a starter', 4], ['6 (1 cup) servings', 6],
  [['1 loaf', '12 servings'], 12], [['24 cookies', '12 servings'], 12], [['4', '4 bowls'], 4],
  ['9x13 pan', undefined], ['9 x 13 inch pan', undefined], ['1,000 ml', undefined], ['4 cups', undefined], ['500g', undefined], ['2 lbs', undefined],
  ['1.5 litres', undefined], ['1 1/2 cups', undefined], ['1 loaf', undefined], ['one 9-inch pie', undefined], ['1 (9-inch) cake', undefined],
  [['1', '1 large flatbread (12 pieces)'], undefined], [['1', '1 loaf'], undefined], [['6', '6 cups'], undefined], ['1 large flatbread', undefined],
  [['6', '6 servings'], 6], [[8, 'one tray'], 8], [1, 1],
  ['1 9-inch pie', undefined], ['1 9 inch pie', undefined], ['1 10-inch tart', undefined], ['1 9x13-inch pan', undefined], ['2 8-inch rounds', undefined],
  ['2 9x5 loaves', undefined], ['3 8-ounce jars', undefined], ['1 9-inch cake (12 slices)', undefined], ['1 9-inch pie, 8 slices', 8], ['1 9-inch pie, serves 8', 8],
  ['3 dozen 2-inch cookies', 36], ['2-layer cake', undefined], ['300 kcal', undefined], ['350 calories per serving', undefined], ['per serving 300', undefined], ['2 1/2 dozen', undefined],
  ['4 x 200 ml jars', undefined], ['serving size 1 cup', undefined], ['12 small or 6 large', undefined], ['a crowd', undefined], ['0', undefined],
];

test('ingredient lines as sites write them, each with the right split and double', () => {
  const wrong = [];
  for (const [line, ...expected] of INGREDIENTS) {
    const [amount, unit, item, doubled] = expected.length ? expected : ['', '', line, ''];
    for (const got of [jsonRow(line), plainRow(line)]) {
      const actual = [...got, scaleAmount(got[0], 2)];
      if (JSON.stringify(actual) !== JSON.stringify([amount, unit, item, doubled])) wrong.push([line, actual]);
    }
  }
  assert.deepEqual(wrong, []);
});

test('times as sites write them, in JSON-LD and as a plain-text label', () => {
  const wrong = [];
  for (const [text, minutes] of TIMES) {
    const json = read(recipe({ cookTime: text })).draft.cookTime;
    const plain = read(`Pie\nCook time: ${text}\nIngredients\n1 egg\nMethod\nMix.`);
    if (json !== minutes || plain.draft.cookTime !== minutes) wrong.push([text, json, plain.draft.cookTime]);
    // An unread label must not turn up as something else.
    assert.deepEqual([plain.draft.title, plain.draft.description, plain.draft.ingredients.length, plain.draft.steps], ['Pie', undefined, 1, ['Mix.']], text);
  }
  assert.deepEqual(wrong, []);
});

test('yields as sites write them', () => {
  const wrong = [];
  for (const [recipeYield, servings] of YIELDS) {
    const got = read(recipe({ recipeYield })).draft.servings;
    if (got !== servings) wrong.push([recipeYield, got]);
  }
  assert.deepEqual(wrong, []);
  const plain = (line) => read(`Pie\n${line}\nIngredients\n1 egg\nMethod\nMix.`).draft.servings;
  assert.equal(plain('Serves 4 as a main, 6 as a starter'), 4);
  assert.equal(plain('Yield: 1 loaf'), undefined);
  assert.equal(plain('Yield: 1 loaf, 12 slices'), 12);
  assert.equal(plain('Makes 4 cups'), undefined);
});

test('a total time is not turned into a wrong one', () => {
  const times = (fields) => {
    const { draft, warnings } = read(recipe(fields));
    return [draft.prepTime, draft.cookTime, ...warnings];
  };
  const workedOut = 'The missing prep or cook time was worked out from the total time.';
  assert.deepEqual(times({ prepTime: 'PT10M', totalTime: 'PT45M' }), [10, 35, workedOut]);
  assert.deepEqual(times({ prepTime: 'PT50M', totalTime: 'PT45M' }), [50, undefined]);
  assert.deepEqual(times({ prepTime: 'PT0M', cookTime: 'PT0M', totalTime: 'PT45M' }), [0, 45, 'Only a total time was found, so it was used as the cook time.']);
  for (const total of ['1:30', '1 hr/20 min', '1,250 minutes']) {
    const { draft } = read(`Pie\nTotal time: ${total}\nIngredients\n1 egg\nMethod\nMix.`);
    assert.deepEqual([draft.prepTime, draft.cookTime], [undefined, undefined], total);
  }
});

test('removed tags and invisible characters do not join digits', () => {
  const lines = [
    '1<sup>1</sup>/<sub>2</sub> cups flour', '1<sup>1</sup>&frasl;<sub>2</sub> cups flour', '1 <sup>1</sup>&frasl;<sub>2</sub> cups flour',
    '<span>1</span><span>1/2</span> cups flour', '1\u200B1/2 cups flour', '1&shy;1/2 cups flour', '1&#8203;1/2 cups flour', '1&zwj;1/2 cups flour',
    '1<!-- x -->1/2 cups flour', '1&lt;b&gt;&lt;/b&gt;1/2 cups flour', '1\u00001/2 cups flour', '1<b>\u200B</b>1/2 cups flour',
  ];
  for (const line of lines) {
    assert.deepEqual(jsonRow(line), ['1 1/2', 'cups', 'flour'], line);
    assert.deepEqual(plainRow(line), ['1 1/2', 'cups', 'flour'], line);
  }
  // Between anything but digits a tag still leaves nothing behind.
  assert.equal(read(recipe({ name: 'P<b>i</b>e' })).draft.title, 'Pie');
});

test('steps that look like labels are kept', () => {
  const steps = (body, before = '') => read(`Pie\n${before}Ingredients\n1 egg\nMethod\n${body}`).draft;
  assert.deepEqual(steps('Mix.\nBake: 30 minutes\nCool.').steps, ['Mix.', 'Bake: 30 minutes', 'Cool.']);
  assert.equal(steps('Mix.\nBake: 30 minutes').cookTime, undefined);
  assert.deepEqual(steps('Mix.\nPreparation: 20 minutes\nCook: 1 hour').steps, ['Mix.', 'Preparation: 20 minutes', 'Cook: 1 hour']);
  assert.deepEqual(steps('Mix.\nBake\nCool.').steps, ['Mix.', 'Bake', 'Cool.']);
  assert.deepEqual(steps('Mix.\nBake\n30 minutes').steps, ['Mix.', 'Bake', '30 minutes']);
  assert.deepEqual(steps('Mix.\nCook time\nCool.').steps, ['Mix.', 'Cook time', 'Cool.']);
  assert.deepEqual(steps('Mix.\nCook time').steps, ['Mix.', 'Cook time']);
  assert.deepEqual(steps('Mix.\nServes 4 with rice.\nCool.').steps, ['Mix.', 'Serves 4 with rice.', 'Cool.']);
  assert.deepEqual(steps('Mix.\nServes\nCool.').steps, ['Mix.', 'Serves', 'Cool.']);
  assert.deepEqual(steps('Mix.\nVideo: watch the folding\nCool.').steps, ['Mix.', 'Video: watch the folding', 'Cool.']);
  assert.deepEqual(steps('Mix.\nCook time: until golden\nCool.').steps, ['Mix.', 'Cook time: until golden', 'Cool.']);

  // A clear label whose value is used is not a step; one whose value is not used stays.
  const used = steps('Mix.\nServes 4\nCook time: 30 minutes\nCool.');
  assert.deepEqual([used.steps, used.servings, used.cookTime], [['Mix.', 'Cool.'], 4, 30]);
  const unused = steps('Mix.\nServes 4\nCook time: 30 minutes\nCool.', 'Serves 6\nCook time: 10 minutes\n');
  assert.deepEqual([unused.steps, unused.servings, unused.cookTime], [['Mix.', 'Serves 4', 'Cook time: 30 minutes', 'Cool.'], 6, 10]);
});

test("a '<' in plain text takes nothing from the lines after it", () => {
  const { draft } = read('Pie\nIngredients\n1 onion <small dice\n2 eggs\n3 plums\nMethod\nHeat to >180 degrees.\nBake.');
  assert.deepEqual(draft.ingredients.map((i) => i.item), ['onion small dice', 'eggs', 'plums']);
  assert.deepEqual(draft.steps, ['Heat to >180 degrees.', 'Bake.']);
  // A script's content is still dropped, however many lines it has, and so is a comment's.
  const script = read('Pie\nIngredients\n1 egg\nMethod\n<script>\nalert(1)\n</script>\n<!-- a\nb -->\nBake.');
  assert.deepEqual(script.draft.steps, ['Bake.']);
});

test('"What to do" and its like start the method', () => {
  for (const heading of ['What to do', 'What to do:', 'What you do', 'What you need to do', 'How to make it', 'How to do it']) {
    const { draft } = read(`Pie\nWhat you need\n1 egg\n${heading}\nMix.\nBake.`);
    assert.deepEqual([draft.ingredients.length, draft.steps], [1, ['Mix.', 'Bake.']], heading);
  }
});

test('storage, make-ahead, nutrition and a copyright line end the steps', () => {
  const after = (tail) => read(`Pie\nIngredients\n1 egg\nMethod\n1. Mix.\n2. Bake.\n${tail}`).draft;
  for (const heading of ['Storage', 'Storing', 'Make ahead', 'Make-Ahead:', 'How to store']) {
    const draft = after(`${heading}\nKeeps for three days.`);
    assert.deepEqual([draft.steps, draft.notes], [['Mix.', 'Bake.'], 'Keeps for three days.'], heading);
  }
  assert.equal(after('Storage: keeps for three days.').notes, 'keeps for three days.');
  for (const line of ['Nutrition', 'Nutrition per serving', '\u00A9 2024 A. Baker', 'Copyright 2024 A. Baker', '(c) 2024 A. Baker', 'A. Baker. All rights reserved.']) {
    const draft = after(`${line}\nFollow us for more`);
    assert.deepEqual([draft.steps, draft.notes], [['Mix.', 'Bake.'], undefined], line);
  }
  // A step lettered (c) is a step, and a copyright line at the top does not hide the labels below it.
  assert.deepEqual(read('Pie\nIngredients\n1 egg\nMethod\n(c) Fold it in.').draft.steps, ['(c) Fold it in.']);
  assert.equal(read('\u00A9 2024 A. Baker\nPie\nServes 4\nIngredients\n1 egg').draft.servings, 4);
  assert.equal(read('\u00A9 2024 A. Baker\nPie\nServes 4\nIngredients\n1 egg').draft.title, 'Pie');
});

const SKIPPED = 'Some lines that may belong to the recipe were left out; compare it with the page.';

test('an advert, a video label or small print in the middle takes nothing with it', () => {
  for (const line of ['Advertisement', 'Video', '\u00A9 Jane Baker', 'Photo by Jane. All rights reserved.']) {
    const ingredients = read(`T\nIngredients\n1 egg\n${line}\n3 plums\nMethod\nMix.\nBake.`);
    assert.deepEqual(ingredients.draft.ingredients.map((i) => i.item), ['egg', 'plums'], line);
    assert.deepEqual([ingredients.draft.steps, ingredients.warnings], [['Mix.', 'Bake.'], []], line);
    const steps = read(`T\nIngredients\n1 egg\nMethod\n1. Mix.\n${line}\n2. Bake.\n3. Cool.`);
    assert.deepEqual([steps.draft.steps, steps.warnings], [['Mix.', 'Bake.', 'Cool.'], []], line);
    assert.deepEqual(read(`T\nIngredients\n1 egg\nMethod\nMix.\n${line}\nBake.`).draft.steps, ['Mix.', 'Bake.'], line);
  }
});

test('other sections in the middle: numbered steps go on, and what looks lost is told', () => {
  const steps = (body) => read(`T\nIngredients\n1 egg\nMethod\n${body}`);
  for (const heading of ['Nutrition', 'Equipment', 'Comments', 'Reviews', '12 reviews']) {
    const resumed = steps(`1. Mix.\n${heading}\nsomething else\n2. Bake.\n3. Cool.`);
    assert.deepEqual([resumed.draft.steps, resumed.warnings], [['Mix.', 'Bake.', 'Cool.'], []], heading);
    // Numbers that do not follow on are someone else's list.
    const other = steps(`1. Mix.\n2. Bake.\n${heading}\n1. Loved it.\n2. So did I.`);
    assert.deepEqual([other.draft.steps, other.warnings], [['Mix.', 'Bake.'], [SKIPPED]], heading);
    assert.deepEqual(steps(`Mix.\n${heading}\nBake for an hour.`).warnings, [SKIPPED], heading);
  }
  for (const heading of ['Nutrition', 'Equipment', 'Comments', 'Reviews']) {
    const lost = read(`T\nIngredients\n1 egg\n${heading}\nSalt, to taste\nMethod\nMix.`);
    assert.deepEqual([lost.draft.ingredients.length, lost.warnings], [1, [SKIPPED]], heading);
  }
  assert.deepEqual(steps('Mix.\nComments: bake for an hour').warnings, [SKIPPED]);
  // A lone '2' among comments is a count of likes when the steps read '1. Mix.'; nor do steps go on after the notes.
  assert.deepEqual(steps('1. Mix.\nComments\n2\nLoved it').draft.steps, ['Mix.']);
  const afterNotes = steps('1. Mix.\nNotes\nKeeps well.\nComments\n2. So did I.');
  assert.deepEqual([afterNotes.draft.steps, afterNotes.warnings], [['Mix.'], [SKIPPED]]);
  // '12 reviews' among the ingredients is the page's rating.
  const rated = read('T\nIngredients\n1 egg\n12 reviews\n3 plums\nMethod\nMix.');
  assert.deepEqual([rated.draft.ingredients.length, rated.warnings], [2, []]);
  // An ordinary page's end, and what stands above the ingredients, need no warning.
  assert.deepEqual(steps('1. Mix.\nNutrition\nCalories: 300\n12 g fat\n300 kcal\n12 Comments\nLoved it').warnings, []);
  assert.deepEqual(read('T\nEquipment\n1 bowl\nIngredients\n1 egg\nMethod\nMix.').warnings, []);
  // After small print, unnumbered text is a footer when the steps are numbered; it is not taken silently.
  const footer = steps('1. Mix.\n2. Bake.\n\u00A9 2024 A. Baker\nuntil golden');
  assert.deepEqual([footer.draft.steps, footer.warnings], [['Mix.', 'Bake.'], [SKIPPED]]);
});

test('a lone label among ingredients or steps takes only a value that fits it', () => {
  for (const label of ['Servings', 'Yield', 'Serves', 'Makes', 'Meal', 'Course', 'Difficulty', 'Tags', 'Cook time']) {
    const { draft } = read(`T\nIngredients\n1 egg\n${label}\n2 cups flour\n3 plums\nMethod\nMix.`);
    assert.deepEqual(draft.ingredients.map((i) => i.item).filter((item) => item !== label), ['egg', 'flour', 'plums'], label);
    for (const field of ['servings', 'category', 'difficulty', 'tags', 'cookTime']) assert.equal(field in draft, false, `${label} ${field}`);
  }
  for (const [value, servings] of [['4', 4], ['4-6', 4], ['4 to 6 people', 4], ['6 servings', 6], ['8 portions', 8]]) {
    const { draft } = read(`T\nIngredients\n1 egg\nServings\n${value}\n3 plums\nMethod\nMix.`);
    assert.deepEqual([draft.servings, draft.ingredients.length], [servings, 2], value);
  }
  // Among the steps, '2' alone is the next step's number, not two minutes.
  const steps = read('T\nIngredients\n1 egg\nMethod\n1\nMix.\nCook time\n2\nBake.').draft;
  assert.deepEqual([steps.steps, steps.cookTime], [['Mix. Cook time', 'Bake.'], undefined]);
});

test('no line of a page between two recipe lines loses an ingredient or a step', () => {
  const PAGE_LINES = [
    'Advertisement', 'ADVERTISEMENT', 'Ad', 'Sponsored', 'Jump to recipe', 'Jump to Recipe', 'Print', 'Print recipe', 'Pin', 'Pin Recipe', 'Save', 'Share',
    '4.8 from 20 votes', '\u2605\u2605\u2605\u2605\u2606', '5 stars', '12 reviews', '(12)', 'Rate this recipe', 'Photo by Jane', 'Photo: Jane Baker', 'The pie, ready to eat',
    'Video', 'Watch the video', 'Video: folding the dough', '\u00A9 2024 Jane Baker', 'Copyright Jane Baker', '(c) 2024 Jane', 'Photo by Jane. All rights reserved.',
    'Servings', 'Serves', 'Yield', 'Makes', 'Prep time', 'Cook time', 'Total time', 'Ready in', 'Prep', 'Cook', 'Bake', 'Total', 'Meal', 'Course', 'Category', 'Difficulty',
    'Tags', 'Keywords', 'Source', 'Link', 'Title', 'Recipe', 'Subject', 'Nutrition', 'Equipment', 'Comments', 'Reviews', 'Leave a comment', 'You may also like', 'FAQ',
    'Servings:', 'Cook time:', 'Meal:', 'Serves 4', '4 servings', 'Cook time: 30 minutes', 'https://example.com/pie',
  ];
  const ingredients = ['1 egg', '3 plums', '2 cups flour', 'Salt, to taste', '20 almonds'];
  const steps = ['Mix the dough.', 'Bake for 30 minutes.', 'Leave it 1 hour.', 'Cool and serve.'];
  const layouts = {
    plain: steps,
    numbered: steps.map((step, i) => `${i + 1}. ${step}`),
    'numbers on their own line': steps.flatMap((step, i) => [`${i + 1}`, step]),
    'step labels': steps.flatMap((step, i) => [`Step ${i + 1}`, step]),
  };
  const lost = [];
  for (const [layout, stepLines] of Object.entries(layouts)) {
    const recipeLines = ['Pie', 'Ingredients', ...ingredients, 'Method', ...stepLines];
    for (const line of PAGE_LINES) {
      for (let at = 2; at <= recipeLines.length; at++) {
        const { draft, warnings } = read([...recipeLines.slice(0, at), line, ...recipeLines.slice(at)].join('\n'));
        const rows = (draft.ingredients ?? []).map((i) => [i.amount, i.unit, i.item].filter(Boolean).join(' '));
        const kept = ingredients.every((one) => rows.includes(one)) && steps.every((step) => (draft.steps ?? []).some((s) => s.includes(step)));
        if (!kept && !warnings.includes(SKIPPED)) lost.push([layout, line, at]);
        // Only a line that starts another section may lose anything at all.
        if (!kept && !/^(?:12 reviews|Nutrition|Equipment|Comments|Reviews|Leave a comment|You may also like|FAQ)$/.test(line)) lost.push([layout, line, at, 'told']);
      }
    }
  }
  assert.deepEqual(lost, []);
});

test('"For the filling" without a colon is a group heading among the ingredients only', () => {
  const lines = ['For the filling', '2 plums', 'For the crumble', '100 g oats', 'For the pan, butter', 'For the glaze 2 tbsp jam'];
  const items = ['plums', 'oats', 'For the pan, butter', 'For the glaze 2 tbsp jam'];
  for (const result of [read(`Pie\nIngredients\n${lines.join('\n')}\nMethod\nMix.`), read(recipe({ recipeIngredient: lines }))]) {
    assert.deepEqual(result.draft.ingredients.map((i) => i.item), items);
    assert.ok(result.warnings.includes('2 group headings were left out.'));
  }
  assert.deepEqual(read('Pie\nIngredients\n1 egg\nMethod\nFor the sauce whisk\nBake.').draft.steps, ['For the sauce whisk', 'Bake.']);
});

test('a title loses the "Subject:" of an email', () => {
  assert.equal(read('Subject: Plum pie\nIngredients\n1 egg').draft.title, 'Plum pie');
});

test('JSON-LD inside CDATA comments is read, in a page and on its own', () => {
  const wraps = [['//<![CDATA[\n', '\n//]]>'], ['/*<![CDATA[*/', '/*]]>*/'], ['/* <![CDATA[ */\n', '\n/* ]]> */'], ['<![CDATA[', ']]>'], ['// <![CDATA[\n', '\n// ]]>']];
  for (const [open, close] of wraps) {
    const wrapped = `${open}${recipe({})}${close}`;
    assert.equal(read(wrapped).draft.title, 'Tidewater Pie', open);
    assert.equal(read(`<html><script type="application/ld+json">\n${wrapped}\n</script></html>`).draft.title, 'Tidewater Pie', open);
  }
});

test('smaller fixes from the review', () => {
  // Lower-casing a tag must not bring an entity to life.
  assert.deepEqual(read(recipe({ keywords: ['&LT;IMG SRC=X&GT;soup', 'a&AMP;b'] })).draft.tags, ['soup', 'a&b']);
  assert.equal(read(recipe({ name: 'So\u{1D173}up\u3164\u2800pot\u{1D17A}' })).draft.title, 'Soup pot');
  const nested = read(recipe({ recipeIngredient: [['1 egg', ['2 plums']]], recipeInstructions: [['Mix.', ['Bake.']]] }));
  assert.deepEqual(nested.draft.steps, ['Mix.', 'Bake.']);
  assert.deepEqual(nested.draft.ingredients.map((i) => i.item), ['egg', 'plums']);
  // A line break inside one of several ingredients is only a space.
  const broken = read(recipe({ recipeIngredient: ['1 cup\n  flour', '1 egg'] }));
  assert.deepEqual(broken.draft.ingredients.map((i) => [i.amount, i.unit, i.item]), [['1', 'cup', 'flour'], ['1', '', 'egg']]);
});
