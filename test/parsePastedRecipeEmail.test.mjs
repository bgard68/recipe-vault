// What stands around a pasted recipe without being part of it: an email's greeting and sign-off,
// a recipe card's unit buttons. Only what is certain is left out; the rest stays, for the user to see.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';

function read(input) {
  const result = parsePastedRecipe(typeof input === 'string' ? input : JSON.stringify(input));
  assert.equal(result.ok, true, result.message);
  return result;
}
const itemsOf = ({ draft }) => draft.ingredients.map((i) => [i.amount, i.unit, i.item].filter(Boolean).join(' '));

const BODY = 'Ingredients\n1 egg\nMethod\n1. Mix.\n2. Bake.';

test('an email greeting is not the title, nor is the chat after it', () => {
  for (const greeting of ['Hi Sam,', 'Hello,', 'Dear Aunt Jo,', 'hey sam,','Hi Sam and Jo,', 'Hi Zo\u00EB,']) {
    assert.equal(read(`${greeting}\nPlum Pie\n${BODY}`).draft.title, 'Plum Pie', greeting);
    const chat = read(`${greeting}\nHere is the pie you asked about. It never fails!\nPlum Pie\nServes 4\n${BODY}`).draft;
    assert.deepEqual([chat.title, chat.servings], ['Plum Pie', 4], greeting);
  }
  const none = read(`Hi Sam,\n${BODY}`);
  assert.deepEqual([none.draft.title, none.warnings], [undefined, ['No title was found.']]);
});

test('a title with an exclamation mark after a greeting is used when there is no other', () => {
  for (const title of ['Plum Pie!', 'Mum\u2019s Pie with Plums!']) {
    const { draft, warnings } = read(`Hi Sam,\nHope you love it!\n${title}\nServes 4\n${BODY}`);
    assert.deepEqual([draft.title, warnings], [title, []], title);
  }
  assert.equal(read(`Hi Sam,\nMerry Christmas!\nPlum Pie\n${BODY}`).draft.title, 'Plum Pie');
  assert.equal(read(`Hi Sam,\nMerry Christmas!\nPlum Pie!\n${BODY}`).draft.title, 'Plum Pie!');
  for (const chat of ['Hope you love it!', 'Enjoy!', 'Here is the pie.']) {
    assert.equal(read(`Hi Sam,\n${chat}\n${BODY}`).draft.title, undefined, chat);
  }
});

test('a title that only resembles a greeting stays', () => {
  for (const title of ['Hello Dolly Bars', 'Hello Dolly!','Hi-Hat Cupcakes', 'Hidden Plum Pie', 'Dear Old Pie', 'What a pie!', 'Hi Sam, this is the plum pie']) {
    assert.equal(read(`${title}\n${BODY}`).draft.title, title);
  }
  // Among the steps it is a step.
  assert.deepEqual(read('Pie\nIngredients\n1 egg\nMethod\nMix.\nHi Sam,').draft.steps, ['Mix.', 'Hi Sam,']);
});

test('a sign-off at the end is not part of the last step', () => {
  for (const signOff of [
    'Love, Mum', 'Love,\nMum', 'Lots of love,\nMum xx', 'Love, mum x', 'Best wishes,\nAnn-Marie O\u2019Neill', 'Kind regards, Jo and Sam', 'Cheers,\nZo\u00EB',
    'Sent from my phone', 'Sent from my iPhone', 'Sent from Outlook for iOS', 'Get Outlook for Android', 'Love,\nMum\nSent from my iPad',
  ]) {
    for (const [steps, wanted] of [['1. Mix.\n2. Bake.', ['Mix.', 'Bake.']], ['Mix.\nBake.', ['Mix.', 'Bake.']]]) {
      const { draft, warnings } = read(`Pie\nIngredients\n1 egg\nMethod\n${steps}\n\n${signOff}\n`);
      assert.deepEqual([draft.steps, warnings], [wanted, []], signOff);
    }
  }
});

test('a last step that only resembles a sign-off stays', () => {
  for (const last of [
    'Serve with love, Mum', 'Love, serve and enjoy', 'Cheers, serve cold', 'Love, Serve hot', 'Thanks to Mum', 'Enjoy!', 'Love', 'Sent from my kitchen: bake it',
    'Cheers,\nServe', 'Love,\nBake for 20 minutes', 'Love,\nBake 5', 'Chill,\nMum', 'Love, Mum\nCool.',
  ]) {
    const { draft } = read(`Pie\nIngredients\n1 egg\nMethod\nMix.\n${last}`);
    assert.deepEqual(draft.steps, ['Mix.', ...last.split('\n')], last);
  }
});

test('unit and quantity buttons among the ingredients are not ingredients', () => {
  for (const line of [
    'US Customary - Metric', 'US Customary \u2013 Metric', 'US Customary | Metric', 'US Customary Metric', 'US Customary', 'Metric', 'US Units \u2022 Metric Units', 'Imperial / Metric',
    '1x 2x 3x', '1x2x3x', '1X 2X 3X', '\u00BDx 1x 2x', '0.5x 1x 2x', '1\u00D7 2\u00D7',
  ]) {
    const result = read(`Pie\nIngredients\n${line}\n1 egg\n3 plums\nMethod\nMix.`);
    assert.deepEqual([itemsOf(result), result.warnings], [['1 egg', '3 plums'], []], line);
  }
  for (const line of ['2x', '2 x 400 g tins beans', '1x egg', 'Metric spoon of salt', 'US flour']) {
    assert.equal(read(`Pie\nIngredients\n${line}\n1 egg\nMethod\nMix.`).draft.ingredients.length, 2, line);
  }
});

test('one entry of a list that holds several ingredients is split, when each has its own amount', () => {
  const items = (...recipeIngredient) => itemsOf(read({ '@type': 'Recipe', name: 'Pie', recipeIngredient, recipeInstructions: ['Mix.'] }));
  assert.deepEqual(items('1 cup flour<br>2 eggs', '3 plums'), ['1 cup flour', '2 eggs', '3 plums']);
  assert.deepEqual(items('<li>1 cup flour</li><li>2 eggs</li>', '3 plums'), ['1 cup flour', '2 eggs', '3 plums']);
  assert.deepEqual(items('1 cup flour&lt;br&gt;2 eggs', '3 plums'), ['1 cup flour', '2 eggs', '3 plums']);
  // Any other line may go on with the one before it.
  assert.deepEqual(items('1 cup flour<br>sifted', '3 plums'), ['1 cup flour sifted', '3 plums']);
  assert.deepEqual(items('1 cup<br>flour', '3 plums'), ['1 cup flour', '3 plums']);
  assert.deepEqual(items('1 cup flour<br>or 2 cups oats', '3 plums').length, 2);
  // A line break that is not markup is only a space.
  for (const space of ['\n', '\r\n', '\u2028', '\u000B', '\u0085']) assert.equal(items(`1 cup flour${space}2 eggs`, '3 plums').length, 2);
});

test('long runs of these stay fast', () => {
  const fill = (unit) => unit.repeat(Math.floor(1_500_000 / unit.length));
  const page = (body) => `Pie\nIngredients\n1 egg\nMethod\nMix.\n${body}`;
  const cases = [
    ...['<!-->', '<!--->', '<!--', '1x ', '1x 2x\n', 'Love,\n', 'Love, Mum\n', 'Hi Sam,\n', 'Sent from my phone\n', 'Metric ', 'Love, A'].flatMap((unit) => [page(fill(unit)), fill(unit)]),
    JSON.stringify({ '@type': 'Recipe', name: 'Pie', recipeIngredient: [fill('1 egg<br>'), fill('1 egg&lt;br&gt;'.slice(0, 5)).slice(0, 300_000)] }),
  ];
  for (const input of cases) {
    const started = performance.now();
    parsePastedRecipe(input);
    const took = performance.now() - started;
    assert.ok(took < 5000, `${JSON.stringify(input.slice(0, 60))} took ${Math.round(took)} ms`);
  }
});

test('a comment opened and closed at once hides nothing after it', () => {
  for (const comment of ['<!-->', '<!--->', '<!---->']) {
    const page = read(`Pie\nIngredients\n1 egg\n${comment}\n3 plums\n<!-- ad -->\nMethod\nMix.`);
    assert.deepEqual(itemsOf(page), ['1 egg', '3 plums'], comment);
    const { draft } = read({ '@type': 'Recipe', name: 'Pie', recipeInstructions: [`Mix.${comment} <img src=x onerror=alert(1)>Bake.<!-- ad --> Cool.`] });
    assert.deepEqual(draft.steps, ['Mix. Bake. Cool.'], comment);
  }
  // A browser does not end these there.
  for (const comment of ['<!--!> hidden -->', '<!---!> hidden -->']) {
    const { draft } = read({ '@type': 'Recipe', name: 'Pie', recipeInstructions: [`Mix.${comment} Bake.`] });
    assert.deepEqual(draft.steps, ['Mix. Bake.'], comment);
  }
});
