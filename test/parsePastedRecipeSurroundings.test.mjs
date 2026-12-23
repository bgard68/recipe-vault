// Lines around a pasted recipe that need the lines beside them, or a closer look, to tell from it:
// greetings without a comma, sign-offs such as 'Thanks,', and a recipe card's buttons. Each is
// tested both ways: what goes, and the real text most like it, which stays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';

function read(input) {
  const result = parsePastedRecipe(input);
  assert.equal(result.ok, true, result.message);
  return result;
}
const itemsOf = ({ draft }) => draft.ingredients.map((i) => [i.amount, i.unit, i.item].filter(Boolean).join(' '));

const BODY = 'Ingredients\n1 egg\nMethod\n1. Mix.\n2. Bake.';
const withSteps = (steps) => read(`Pie\nIngredients\n1 egg\nMethod\n${steps}`).draft.steps;
const withIngredients = (lines) => read(`Pie\nIngredients\n${lines}\n1 egg\n3 plums\nMethod\nMix.`);

test('a greeting without a comma is not the title', () => {
  const greetings = [
    'Hi Sam', 'Hi Sam!', 'hi sam', 'Hey Sam.', 'Hi', 'Hello!', 'Hi there!', 'Hi all', 'Hi Mum & Dad', 'Hi Aunt Jo!', 'Hey Zo\u00EB', 'Hi Sam -',
    'Hello Sam', 'Hello Sam!', 'Dear Sam', 'Dear Aunt Jo', 'Hello everyone!',
  ];
  for (const greeting of greetings) {
    assert.equal(read(`${greeting}\nPlum Pie\nServes 4\n${BODY}`).draft.title, 'Plum Pie', greeting);
    const chat = read(`${greeting}\nHere is the pie you asked about.\nPlum Pie\n${BODY}`).draft;
    assert.equal(chat.title, 'Plum Pie', `${greeting}, then chat`);
    assert.equal(read(`${greeting}\nRecipe: Plum Pie\n${BODY}`).draft.title, 'Plum Pie', `${greeting}, then a label`);
  }
  // A number does not make a line a rating or a date.
  for (const title of ['7-Layer Dip', '5 Ingredient Cookies', '30-Minute Chilli', 'Gingerbread Stars', 'Marble Cake', 'Bypass Pie']) {
    assert.equal(read(`Hi Sam\n${title}\n${BODY}`).draft.title, title);
  }
  // Nothing else can be the title, so the line is kept for the user to see.
  assert.equal(read(`Hi Sam!\n${BODY}`).draft.title, 'Hi Sam!');
  assert.equal(read(`Hi!\n${BODY}`).draft.title, undefined);
});

test('what a page prints under a title does not take its place', () => {
  const under = [
    '4.8 from 20 votes', '5 stars', '4.8 (20)', '\u2605\u2605\u2605\u2605\u2605', '12 ratings', 'By Jane Doe', 'by Jane', 'Posted May 3', 'Published 3 June 2024', 'May 3, 2024',
    '3rd May', '03/05/2024', 'Updated yesterday', '2 days ago', '30 minutes',
  ];
  for (const title of ['Hello Sunshine', 'Hey Pesto!', 'Hey Presto']) {
    for (const line of under) assert.equal(read(`${title}\n${line}\n${BODY}`).draft.title, title, `${title} / ${line}`);
  }
});

test('a title that starts like a greeting stays, whatever follows it', () => {
  const titles = [
    'Hi-Protein Pancakes', 'Hi Protein Pancakes', 'Hi Protein', 'Hi-Hat Cupcakes', 'Hello Dolly Bars', 'Hello Dolly', 'Hello Dollies!', 'Hello Sunshine',
    'Dear Old Pie', 'Hey Presto Pasta', 'Hey Presto', 'Hey Pesto!', 'Highland Pie', 'Hello Kitty Birthday Cake', 'Hi Sam, this is the plum pie',
  ];
  for (const title of titles) {
    for (const next of ['', 'Serves 4\n', 'Prep time\n10 minutes\n', 'A bright little recipe to start a grey and rainy day\n', 'Serves 4\nA sunny bake\n']) {
      assert.equal(read(`${title}\n${next}${BODY}`).draft.title, title, `${title} / ${next}`);
    }
  }
});

test('the common sign-offs before a name are not part of the last step', () => {
  for (const signOff of [
    'Thanks,\nSam', 'Thanks, Sam', 'Thanks!\nSam', 'Many thanks,\nSam', 'Thank you,\nSam', 'Thanks again,\nAunt Jo', 'Best,\nSam', 'Best, Sam', 'All the best,\nSam x',
    'Take care,\nSam', 'Take care, Sam', 'With love,\nMum', 'Talk soon,\nJo and Sam', 'Warmly,\nRosemary', 'Best,\nSam\nSent from my iPhone',
  ]) {
    assert.deepEqual(withSteps(`1. Mix.\n2. Bake.\n\n${signOff}`), ['Mix.', 'Bake.'], signOff);
  }
});

test('a last step that starts like a sign-off stays', () => {
  for (const last of [
    'Best served warm', 'Best, Served Warm', 'Best,\nServed Warm', 'Best eaten fresh', 'Take care, the pan is hot', 'Take care, Hot Pan', 'Take care,\nPan Is Hot',
    'Thanks to Mum', 'Thanks', 'Best', 'Take care', 'Take care when you lift it out', 'Warmly spiced. Enjoy!', 'Take care,\nServe', 'Best with cream,\nJam',
    'Best, Next Day', 'Best,\nNext Day', 'Best, Overnight', 'Take care, Sugar Burns',
  ]) {
    assert.deepEqual(withSteps(`Mix.\n${last}`), ['Mix.', ...last.split('\n')], last);
  }
  // Only the very end is looked at.
  assert.deepEqual(withSteps('Mix.\nThanks,\nSam\nBake.'), ['Mix.', 'Thanks,', 'Sam', 'Bake.']);
});

test('unit switches and scale buttons are not ingredients, on one line or on several', () => {
  for (const buttons of [
    'Cups | Grams', 'Cups / Grams', 'cups grams', 'US Cups | Metric', 'Cups | Grams | Ounces', 'Units: US | Metric', 'US | Metric', 'Switch to metric', 'Switch to US Customary',
    'Convert to grams', 'Switch units to metric', 'Show metric measurements', 'View in grams', 'Scale 1x 2x 3x', 'Scale: 1x 2x 3x',
    'US\nMetric', 'Metric\nUS', 'Cups\nGrams', 'Imperial\nMetric', '1X\n2X\n3X', '\u00BDx\n1x\n2x', '1\u00D7\n2\u00D7', 'US\nMetric\n1X\n2X\n3X', 'Scale\n1x\n2x\n3x', '1x 2x 3x\nUS\nMetric',
  ]) {
    const result = withIngredients(buttons);
    assert.deepEqual([itemsOf(result), result.warnings], [['1 egg', '3 plums'], []], buttons);
  }
});

test('an ingredient that resembles a button stays', () => {
  for (const line of [
    '2x', '1x egg', '2 x 400 g tins beans', '1 cup grams', '2 cups', 'US flour', 'US', 'Cups', 'Metric spoon of salt', 'Gram flour', '100 grams', 'Cups of tea | Biscuits',
    'Switch to oat milk', 'Convert to grams of sugar', 'Imperial mints', '8 ounces cream cheese', '2x\n400 g tins beans', '2x\nCups\nflour',
  ]) {
    assert.equal(withIngredients(line).draft.ingredients.length, 2 + line.split('\n').length, line);
  }
});

test('hostile text in these places is read as text, and stays fast', () => {
  const { draft } = read(`Hi <img src=x onerror=alert(1)>Sam!\nPlum Pie\nIngredients\n<b>Cups</b> | <i>Grams</i>\n1 egg\nMethod\nMix.\nThanks,<script>alert(1)</script>\nSam`);
  assert.deepEqual([draft.title, draft.ingredients.length, draft.steps], ['Plum Pie', 1, ['Mix.']]);

  const fill = (unit) => unit.repeat(Math.floor(1_500_000 / unit.length));
  const units = [
    'Hi Sam\n', 'Hi Sam ', 'Hello Sam\n', 'Hello Sam and ', 'Hi ', 'Dear', '!', 'Thanks,\nSam\n', 'Thanks, ', 'Best, Hot ', 'US\n', 'US ', 'Cups | ', 'Cups | Grams\n', '1x\n', '1X\nUS\n', 'Switch to ', 'Scale\n',
  ];
  for (const unit of units) {
    for (const input of [fill(unit), `Hi ${fill(unit)}`, `Pie\nIngredients\n1 egg\n${fill(unit)}\nMethod\nMix.\n${fill(unit).slice(0, 400_000)}`]) {
      const started = performance.now();
      parsePastedRecipe(input);
      const took = performance.now() - started;
      assert.ok(took < 5000, `${JSON.stringify(input.slice(0, 40))} took ${Math.round(took)} ms`);
    }
  }
});
