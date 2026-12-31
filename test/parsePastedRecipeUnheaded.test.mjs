// Recipes without headings, as social media posts and the text a phone copies from a photo have
// them: the ingredients are found by their amounts, and the steps are what follows. What matters
// most is that no line is lost: a guess can be wrong, so the user is told to check it. Also the
// lines a social media page puts around a post. All names and wording are made up for these tests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';
import { PASTE_LIMITS, RECIPE_LIMITS } from '../src/utils/pastedLimits.ts';

const REFUSAL = 'No ingredients or steps were found. Paste the recipe with its headings, such as Ingredients and Instructions.';
const GUESSED = 'Some headings are missing, so check that the ingredients and steps are in the right place.';

/** The draft and warnings, with each ingredient as one text. */
function read(input) {
  const result = parsePastedRecipe(input);
  assert.equal(result.ok, true, result.message);
  const { ingredients = [], ...draft } = result.draft;
  return { draft, items: ingredients.map((i) => [i.amount, i.unit, i.item].filter(Boolean).join(' ')), warnings: result.warnings };
}
const stepsOf = (after) => read(`Plum Sauce\n2 cups plums\n1 cup sugar\n${after}`).draft.steps;

const DIP_INGREDIENTS = `- 1 lb white American cheese, cubed
- 1/2 cup milk, plus up to 2 tbsp to thin
- 1/4 cup heavy cream, optional
- 1 can (4 oz) chopped green chiles
- 2 tsp ground cumin
- 2 tsp garlic powder`;

const DIP_AS_POSTED = `Mexican Restaurant-Style Cheese Dip

The secret of a silky dip is a block of cheese from the deli. It takes six things and ten minutes, and nobody has to leave the house.

${DIP_INGREDIENTS}

Warm the cheese, milk and cream in a small pan over low heat, stirring now and then, until silky, about 8 minutes. Add the green chiles, cumin and garlic powder, and loosen with a little more milk if it is thick.

Never let it boil, so that the cheese stays silky and does not split.

#DipoftheDay #Snacks`;

const DIP_AS_COPIED = `Made Up Kitchen \u00B7 Follow
Poster based in Atlantis \u00B7 5h
Mexican Restaurant-Style Cheese Dip
The secret of a silky dip is a block of cheese from the
deli. It takes six things and ten minutes, and nobody has
to leave the house.
${DIP_INGREDIENTS}
Warm the cheese, milk and cream in a small pan over low
heat, stirring now and then, until silky, about 8 minutes.
Add the green chiles, cumin and garlic powder, and loosen
with a little more milk if it is thick.
Never let it boil, so that the cheese stays silky and does
not split.
#DipoftheDay #Snacks
See translation
1.2K likes \u00B7 45 comments \u00B7 12 shares
Like Comment Share
Some Reader
So good!`;

for (const [name, text] of [['as posted', DIP_AS_POSTED], ['as a phone copies it, with the page around it', DIP_AS_COPIED]]) {
  test(`a post without headings, ${name}`, () => {
    const { draft, items, warnings } = read(text);
    assert.deepEqual(draft, {
      title: 'Mexican Restaurant-Style Cheese Dip',
      description: 'The secret of a silky dip is a block of cheese from the deli. It takes six things and ten minutes, and nobody has to leave the house.',
      steps: [
        'Warm the cheese, milk and cream in a small pan over low heat, stirring now and then, until silky, about 8 minutes.',
        'Add the green chiles, cumin and garlic powder, and loosen with a little more milk if it is thick.',
        'Never let it boil, so that the cheese stays silky and does not split.',
      ],
    });
    assert.deepEqual(items, DIP_INGREDIENTS.replaceAll('- ', '').split('\n'));
    assert.deepEqual(warnings, [GUESSED]);
  });
}

test('numbered steps: one per number, with labels and notes around them', () => {
  const { draft, items } = read(
    'Skillet Cornbread\nGood with a bowl of chili on a cold day.\nServes 6\n1 cup cornmeal\n2 eggs\nSalt\n' +
      '1. Heat the oven to 400 F. Grease a skillet.\n2. Mix everything and pour into\nthe skillet.\n3. Bake 20 min.\nNotes\nBest eaten warm.'
  );
  assert.deepEqual(draft, {
    title: 'Skillet Cornbread',
    description: 'Good with a bowl of chili on a cold day.',
    servings: 6,
    steps: ['Heat the oven to 400 F. Grease a skillet.', 'Mix everything and pour into the skillet.', 'Bake 20 min.'],
    notes: 'Best eaten warm.',
  });
  assert.deepEqual(items, ['1 cup cornmeal', '2 eggs', 'Salt']);
  assert.deepEqual(stepsOf('1 Boil the plums\n2 Add the sugar'), ['Boil the plums', 'Add the sugar'], 'numbers without a full stop');
});

test('bullets and fraction characters: a bulleted step is one step', () => {
  const { draft, items } = read(
    'Oat Bars\n\u2022 1\u00BD cups oats\n\u2022 \u00BD cup honey\n\u2022 Raisins\n\u2022 Melt the honey in a small\npan. Do not let it brown.\n\u2022 Stir in the oats'
  );
  assert.deepEqual(items, ['1 1/2 cups oats', '1/2 cup honey', 'Raisins']);
  assert.deepEqual(draft, { title: 'Oat Bars', steps: ['Melt the honey in a small pan. Do not let it brown.', 'Stir in the oats'] });
});

test('emoji as bullets and numbers', () => {
  const { draft, items } = read(
    '\u{1F9C0} Baked Feta\n\u2705 8 oz feta\n\u2705 2 tbsp honey\n1\uFE0F\u20E3 Bake the feta 15 min.\n2\uFE0F\u20E3 Drizzle with honey!'
  );
  assert.deepEqual(draft, { title: 'Baked Feta', steps: ['Bake the feta 15 min.', 'Drizzle with honey!'] });
  assert.deepEqual(items, ['8 oz feta', '2 tbsp honey']);
});

test('ingredients: without units or amounts, with a full stop, wrapped, or in groups', () => {
  const cases = [
    ['2 eggs\n3 potatoes\nolive oil\nSalt and pepper', ['2 eggs', '3 potatoes', 'olive oil', 'Salt and pepper']],
    ['Leftover rice\n2 eggs\n1 cup peas', ['Leftover rice', '2 eggs', '1 cup peas']],
    ['2 cups flour\n1 tsp salt\nsunflower oil, for cooking', ['2 cups flour', '1 tsp salt', 'sunflower oil, for cooking']],
    ['2 cups stock\n1 onion\nSalt and pepper to taste.\n1 cup cream', ['2 cups stock', '1 onion', 'Salt and pepper to taste.', '1 cup cream']],
    ['1 cup flour\n1 cup sugar. I use less.\n1 cup milk\n2 eggs', ['1 cup flour', '1 cup sugar. I use less.', '1 cup milk', '2 eggs']],
    ['1 can tomatoes, with\nall of their juice\n1/2 cup milk, plus up to\n2 tbsp to thin', ['1 can tomatoes, with all of their juice', '1/2 cup milk, plus up to 2 tbsp to thin']],
    ['1 - 14 oz can tomatoes\n1 onion', ['1 - 14 oz can tomatoes', '1 onion']],
    ['For the slaw:\n1 cup cabbage\n1 lime\nFor the fish:\n1 lb cod', ['1 cup cabbage', '1 lime', '1 lb cod']],
  ];
  for (const [list, expected] of cases) {
    const { draft, items } = read(`Supper\n${list}\nFry it all. Serve.`);
    assert.deepEqual([items, draft.steps], [expected, ['Fry it all.', 'Serve.']], list);
  }
  assert.equal(read('7 Layer Dip\n1 can beans\n1 cup salsa\nLayer in a bowl.').draft.title, '7 Layer Dip');
});

test('sentences: split at their ends only', () => {
  const cases = {
    'Boil at approx. 220 F. for 1.5 hours. Cool.': ['Boil at approx. 220 F. for 1.5 hours.', 'Cool.'],
    'Boil approx. Ten minutes will do.': ['Boil approx. Ten minutes will do.'],
    'Heat to 350 F. Convection ovens need less.': ['Heat to 350 F. Convection ovens need less.'],
    // A unit does end the sentence when the next word starts an instruction.
    'Heat to 350 F. Bake 10 min. Serve.': ['Heat to 350 F.', 'Bake 10 min.', 'Serve.'],
    'Boil until it thickens (it will). "Done?" Pour.': ['Boil until it thickens (it will).', '"Done?"', 'Pour.'],
  };
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(stepsOf(text), expected, text);
});

test('steps: a line break ends one unless the sentence goes on', () => {
  assert.deepEqual(stepsOf('Boil the plums\nAdd the sugar\nCool'), ['Boil the plums', 'Add the sugar', 'Cool']);
  assert.deepEqual(stepsOf('fry on a hot pan\nflip when it bubbles'), ['fry on a hot pan', 'flip when it bubbles']);
  assert.deepEqual(stepsOf('180 C for 20 minutes\nServe'), ['180 C for 20 minutes', 'Serve'], 'a temperature, not 180 cups');
  assert.deepEqual(stepsOf('Boil for about\n1.5 hours on a low-\nmedium heat with\nCinnamon.\nCool.'), [
    'Boil for about 1.5 hours on a low-medium heat with Cinnamon.',
    'Cool.',
  ]);
});

test('among the steps, a second list keeps its lines and a tip is one remark', () => {
  const cake = read('Cake\n2 cups flour\n3 eggs\nBake it.\nFrosting\n8 oz cream cheese\n2 cups sugar\nBeat together.');
  assert.deepEqual(cake.draft.steps, ['Bake it.', 'Frosting', '8 oz cream cheese', '2 cups sugar', 'Beat together.']);
  assert.deepEqual(cake.warnings, [GUESSED]);
  const jam = read('Jam\n2 cups plums\n1 cup sugar\nBoil the plums.\nTips: use ripe ones.\nAdd the sugar. Cool.').draft;
  assert.deepEqual([jam.steps, jam.notes], [['Boil the plums.', 'Add the sugar.', 'Cool.'], 'Tips: use ripe ones.']);
});

test('text without a list of ingredients is refused as before', () => {
  const texts = {
    prose: 'We went to the lake.\nIt was cold and we stirred the pot of soup for 2 hours.\nThen we went home.',
    'a list without amounts': 'eggs\nmilk\nbread',
    'counts without measures or steps': '2 eggs\n1 milk\n3 bread',
    article: 'City council meets\nThe council met for 3 hours to discuss the budget.\n12 members were there. 3 people spoke, and 2 left early.\nThe mayor said the pot of money is empty.',
    'an article with a list': 'Final score\n3 goals\n2 assists\n1 red card\nThe keeper let in two late goals. Turn to page 5 for more.',
    'a report with measures': 'Beach clean-up\n40 kg of plastic was collected\n12 bags of glass were collected\n3 bags of rope had washed up\nThanks to all who came.',
    'a notice about cooking': 'Opening night\n2 chefs will show you around\n3 waiters are at the door\nCome and cook with us.',
    'tips about cooking': 'Why we cook\n5 reasons to start\n10 minutes a day is enough\nChop, stir and bake with friends.',
    packing: 'Camping trip\n2 tents\n4 sleeping bags\n1 torch\nLeave at noon. Bring water.',
  };
  for (const [name, text] of Object.entries(texts)) assert.deepEqual(parsePastedRecipe(text), { ok: false, message: REFUSAL }, name);
});

test('measured ingredients without steps are read, and the missing steps named', () => {
  const { items, warnings } = read('Plum Pie\n2 lb plums\n1 cup sugar');
  assert.deepEqual([items, warnings], [['2 lb plums', '1 cup sugar'], [GUESSED, 'No steps were found.']]);
});

test('a heading for the steps only: the list before it is the ingredients', () => {
  const { draft, items, warnings } = read(
    'Plum Sauce\nA dark sauce for a cold evening.\nServes 4\n\u2705 2 cups plums\n1 cup sugar\nSalt\nFresh mint and a few more plums\nDirections:\nBoil it all. Stir often.\nCool.\nNotes\nKeeps a week.'
  );
  assert.deepEqual(items, ['2 cups plums', '1 cup sugar', 'Salt', 'Fresh mint and a few more plums']);
  // The steps are split as under any heading: by line.
  assert.deepEqual(draft, {
    title: 'Plum Sauce', description: 'A dark sauce for a cold evening.', servings: 4, steps: ['Boil it all. Stir often.', 'Cool.'], notes: 'Keeps a week.',
  });
  assert.deepEqual(warnings, [GUESSED]);
  assert.deepEqual(read('Pancakes\n2 eggs\n1 cup milk\nPreparation: Mix it all and fry.').items, ['2 eggs', '1 cup milk']);
  assert.deepEqual(
    read('Pie\n2 cups flour\n1 cup butter\nChill the butter first in the pan.\n2 lb plums\n1 cup sugar\nMethod\nMix. Bake.').items,
    ['2 cups flour', '1 cup butter', 'Chill the butter first in the pan.', '2 lb plums', '1 cup sugar'],
    'a second list stays a list'
  );
  // Amounts below the steps are not the list that is missing.
  assert.deepEqual(read('Plum Sauce\nMethod\nBoil the plums.\nNutrition\n2 cups water\n1 cup sugar').items, []);
});

test('a heading for the ingredients only: clear instructions after the list are the steps', () => {
  const { draft, items, warnings } = read('Plum Sauce\nIngredients\nSalt\n2 cups plums\n1 cup sugar\nBoil the plums for\n10 minutes. Add the sugar.\nCool.\nNotes\nKeeps a week.');
  assert.deepEqual(items, ['Salt', '2 cups plums', '1 cup sugar']);
  assert.deepEqual(draft, { title: 'Plum Sauce', steps: ['Boil the plums for 10 minutes.', 'Add the sugar.', 'Cool.'], notes: 'Keeps a week.' });
  assert.deepEqual(warnings, [GUESSED]);
});

test('a heading for the ingredients only: when more of them may follow, all lines stay ingredients', () => {
  const kebabs = read('Kebabs\nIngredients\nMarinade:\n2 tbsp oil\n1 tsp cumin\nMix in a bowl and set aside.\nKebabs:\n1 lb lamb\n2 onions\n1 cup yogurt');
  assert.deepEqual(kebabs.items, ['2 tbsp oil', '1 tsp cumin', 'Mix in a bowl and set aside.', '1 lb lamb', '2 onions', '1 cup yogurt']);
  assert.deepEqual(kebabs.warnings, ['No steps were found.', '2 group headings were left out.']);
  const spices = read('Plum Sauce\nIngredients\n2 cups plums\n1 cup sugar\nSeason salt\nMix of dried herbs, as you like them\nVanilla');
  assert.deepEqual([spices.items.length, spices.warnings], [5, ['No steps were found.']]);
  const topping = read('Plum Sauce\nIngredients\n2 cups plums\n1 cup sugar\nFor topping, some cream.\nVanilla');
  assert.deepEqual([topping.items.length, topping.warnings], [4, ['No steps were found.']]);
});

const headed = (steps, ingredients = '1 egg') => read(`Pie\nIngredients\n${ingredients}\nMethod\n${steps}`);

test('page lines are dropped from a recipe with headings too', () => {
  for (const line of [
    '#PieoftheDay #Baking', '#pie, #30minutemeals', 'Follow', 'Made Up Kitchen \u00B7 Follow\n5h', '2d \u00B7 \u{1F30E}', 'Edited \u00B7 3w', '.', 'Poster based in Atlantis \u00B7 5h', 'See translation',
    '12 likes', '1.2K likes 45 comments 12 shares', 'Like Comment Share', 'View all 12 comments', 'Liked by somebody and 12 others',
  ]) {
    const { draft, items, warnings } = headed(`Mix.\n${line}\nBake.`, `1 egg\n${line}\n3 plums`);
    assert.deepEqual([draft.steps, items, warnings], [['Mix.', 'Bake.'], ['1 egg', '3 plums'], []], line);
  }
  assert.deepEqual(headed('Bake it! #pie #yum').draft.steps, ['Bake it!']);
  assert.equal(read('5h\nPie\nIngredients\n1 egg\nMethod\nMix.').draft.title, 'Pie');
});

test('a real line that resembles a page line stays whole', () => {
  for (const line of [
    'Follow the recipe on the box', 'Like a pancake, flip it', 'Cool for 5h', '3h', '2K', 'Serve with my #cornbread', 'Top with fresh #basil', 'Top with fresh #basil #mint', 'Use a #2 scoop', 'Wilton tip #1M',
    '12 likes it hot', 'Poster based in Atlantis. Bake it.',
  ]) {
    assert.deepEqual(headed(`Mix.\n${line}\nBake.`).draft.steps, ['Mix.', line, 'Bake.'], line);
  }
});

test('hashtags and short times that are a label\'s value, or a heading, are kept', () => {
  const { draft, items } = read('Pie\nCook time\n1h\nTags\n#quick\n#Ingredients\n1 egg\n#Method\nMix.');
  assert.deepEqual(draft, { title: 'Pie', cookTime: 60, tags: ['quick'], steps: ['Mix.'] });
  assert.deepEqual(items, ['1 egg']);
});

test('no line of a recipe is lost, whatever the order of its lines', () => {
  let state = 20261231; // A fixed seed, so a failure can be repeated.
  const random = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * n);
  };
  const lines = [
    '2 cups flour', '1 onion', '- 3 eggs', '\u00BD cup milk', '1 cup sugar. Brown is best.', '1 can (14 oz) beans', 'Leftover rice', 'Salt and pepper to taste.', 'sunflower oil, for cooking', 'Lime wedges',
    'Fresh cilantro and more lime wedges', 'Boil the stock.', 'stir until thick', 'Heat to 350 F. Bake 20 min.', '1. Whisk the cream', '2. Fold it in', '\u2022 Knead the dough', 'In a large bowl, combine it all',
    'Rest for\n10 minutes', '3h', 'Tips: use ripe plums.', 'Quick', 'So easy!', 'Wilton tip #1M', '\u{1F9C0} Grate the cheese', 'An old recipe from a cold and windy island',
  ];
  let guessed = 0;
  for (let round = 0; round < 8000; round++) {
    const used = Array.from({ length: 3 + random(9) }, () => lines[random(lines.length)]);
    const heading = [[], [], ['Ingredients'], ['Directions']][random(4)];
    // Above a heading for the ingredients stands the introduction, which is read as it always was.
    const at = heading[0] === 'Ingredients' ? 0 : random(used.length);
    const text = ['Harbour Supper', ...used.slice(0, at), ...heading, ...used.slice(at)].join('\n');
    const result = parsePastedRecipe(text);
    if (!result.ok || !result.warnings.includes(GUESSED)) continue;
    guessed++;
    const { draft, warnings } = result;
    if (warnings.includes('A long description was left out.')) continue;
    const kept = JSON.stringify([draft.title, draft.description, draft.steps, draft.notes, draft.ingredients?.map((i) => [i.amount, i.unit, i.item].join(' '))]);
    // Under a heading for the steps, 'Tips:' is a heading itself, and only its text is kept.
    for (const word of used.join(' ').replaceAll('Tips:', '').match(/\p{L}{3,}/gu)) assert.ok(kept.includes(word), `${word} is lost from ${JSON.stringify(text)}`);
  }
  assert.ok(guessed > 1000, `only ${guessed} were read without all headings`);
});

test('limits and fixed warnings hold for text without headings', () => {
  const marker = 'zqxmarker';
  const { draft, items, warnings } = read(`Pie\n${`1 cup ${marker}\n`.repeat(300)}Mix ${marker.repeat(500)}.\n${`Bake ${marker}. `.repeat(300)}`);
  assert.equal(items.length, RECIPE_LIMITS.MaxIngredients);
  assert.equal(draft.steps.length, RECIPE_LIMITS.MaxSteps);
  assert.ok(draft.steps.every((step) => step.length <= RECIPE_LIMITS.MaxStepLength));
  assert.deepEqual(warnings.slice(0, 3), [GUESSED, 'Only the first 200 ingredients were kept.', 'Only the first 100 steps were kept.']);
  for (const warning of warnings) assert.ok(!warning.includes(marker));
  // One paragraph becomes more lines than are read, so the notes under it are not reached.
  const long = read(`Pie\n1 cup milk\n2 eggs\n${'Mix. '.repeat(PASTE_LIMITS.textLines)}\nNotes\nKeeps a week.`);
  assert.equal(long.draft.notes, undefined);
  assert.ok(long.warnings.includes('The paste was very long, so its end was not read.'));
});

test('hostile text without headings is read in time that grows with its length', (t) => {
  // This takes some 0.1 s, and 4 s or more when each line or character is compared with all others.
  const size = PASTE_LIMITS.inputBytes / 8;
  const units = [
    '1 cup milk\n', '1 egg\nFry\n', '1 egg\nServe it.\n', '1 egg\nmilk, with\n', '1 cup milk, with\n', '1 cup (milk\n', 'milk\n', 'For the pie\n', '1 ', '\u00BD ', '(', 'A. ', '.', 'min. A', 'a-\n', '- ', '1. a\n', '1 Mix\n2 Mix\n',
    '#a ', '#1', '\u00B7 ', '1 like ', '5h\n', 'Tips: a\n', 'Tags\n#a\n', '\u{1F9C0}', '\u4E00', 'salt ',
  ];
  let slowest = ['', 0];
  for (const unit of units) {
    const run = unit.repeat(Math.floor(size / Buffer.byteLength(unit)));
    const frames = {
      top: `Pie\n${run}\n1 cup milk\n2 eggs\nBake it.`,
      list: `Pie\n1 cup milk\n${run}\n2 eggs\nBake it.`,
      steps: `Pie\n1 cup milk\n2 eggs\nBake it until golden on top.\nCool ${run}`,
    };
    for (const [frame, input] of Object.entries(frames)) {
      const started = performance.now();
      const result = parsePastedRecipe(input);
      const took = performance.now() - started;
      if (took > slowest[1]) slowest = [`${frame} ${unit}`, took];
      assert.ok(took < 2000, `${frame} with ${JSON.stringify(unit)} took ${Math.round(took)} ms`);
      // Proof that the text got past the search for the list, to the code that reads the steps.
      if (frame === 'steps') assert.match(result.draft?.steps?.[0] ?? '', /^Bake it until golden on top\./, unit);
    }
  }
  t.diagnostic(`slowest ${JSON.stringify(slowest[0])}: ${Math.round(slowest[1])} ms`);
});
