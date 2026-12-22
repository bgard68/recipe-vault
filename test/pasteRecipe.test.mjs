// "Paste a recipe" in the new-recipe form, with a fake parser: the draft fills the form for review
// and nothing is saved until Create Recipe; typed values are only replaced after the user confirms;
// a failure leaves the form and the pasted text alone; pasted content is only ever shown as text.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';

const realConfirm = window.confirm;
const realConsoleError = console.error;
let confirmAnswer;
let confirmQuestions;
beforeEach(() => {
  confirmAnswer = false;
  confirmQuestions = [];
  window.confirm = (message) => {
    confirmQuestions.push(message);
    return confirmAnswer;
  };
});
afterEach(() => {
  cleanup();
  window.confirm = realConfirm;
  console.error = realConsoleError;
});

const DRAFT = {
  title: 'Lentil Soup',
  description: 'Warming.',
  category: 'Lunch',
  difficulty: 'Easy',
  prepTime: 0,
  cookTime: 35,
  servings: 6,
  tags: ['vegan', 'soup'],
  ingredients: [
    { id: 'same', amount: '2', unit: 'cups', item: 'lentils' },
    { id: 'same', amount: '', unit: '', item: 'salt' },
  ],
  steps: ['Rinse', 'Simmer'],
  notes: 'Freezes well.',
  imageUrl: 'https://example.com/soup.jpg',
  sourceUrl: 'https://example.com/soup',
};

const filled = (draft, warnings = []) => () => ({ ok: true, draft, warnings });

/** Renders the form with a fake parser and records what it was given, saves and closes. */
function renderForm(parse, initial = null) {
  const parsed = [];
  const saved = [];
  const closed = [];
  render(
    h(RecipeFormModal, {
      initial,
      saving: false,
      onCancel: () => closed.push('cancel'),
      onSubmit: async (input) => {
        saved.push(input);
      },
      parsePasted: (text) => {
        parsed.push(text);
        return parse(text);
      },
    })
  );
  return { parsed, saved, closed };
}

const openButton = () => screen.getByRole('button', { name: 'Paste a recipe' });
const pasteBox = () => screen.queryByLabelText('Recipe text');
const field = (name) => document.querySelector(`[name="${name}"]`);
const values = (name) => [...document.querySelectorAll(`[name="${name}"]`)].map((el) => el.value);
const type = (name, value) => fireEvent.change(field(name), { target: { value } });
function pressFill() {
  const button = screen.getByRole('button', { name: 'Fill in the form' });
  button.focus(); // A real click does this; fireEvent.click alone does not.
  fireEvent.click(button);
}
// Checked as booleans: a failing assert.equal on DOM nodes makes node:assert walk the whole DOM.
const isFocused = (el) => document.activeElement === el;
const boxIsClosed = () => pasteBox() === null;

function paste(text = 'some recipe text') {
  if (boxIsClosed()) fireEvent.click(openButton());
  fireEvent.change(pasteBox(), { target: { value: text } });
  pressFill();
}

test('a draft fills the whole form, and only Create Recipe saves it', async () => {
  const { parsed, saved } = renderForm(filled(DRAFT));
  paste('my recipe');
  assert.deepEqual(parsed, ['my recipe']);
  assert.deepEqual(confirmQuestions, [], 'an untouched form is filled without asking');
  assert.equal(field('title').value, 'Lentil Soup');
  assert.equal(field('prepTime').value, '0', 'a time of 0 is a value, not a missing one');
  assert.deepEqual(values('ingredientItem'), ['lentils', 'salt']);
  assert.deepEqual(values('step'), ['Rinse', 'Simmer']);
  assert.deepEqual(saved, [], 'filling in the form saved nothing');

  fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));
  await waitFor(() => assert.equal(saved.length, 1));
  const { ingredients, ...rest } = saved[0];
  const { ingredients: draftIngredients, ...draftRest } = DRAFT;
  assert.deepEqual(rest, { ...draftRest, rating: 0, favorite: false });
  assert.deepEqual(
    ingredients.map(({ id: _id, ...row }) => row),
    draftIngredients.map(({ id: _id, ...row }) => row)
  );
  assert.equal(new Set(ingredients.map((i) => i.id)).size, 2, 'each ingredient has its own id');
});

test('after filling, the box closes, focus is on the title and the result is announced', () => {
  renderForm(filled(DRAFT));
  const status = screen.getByRole('status');
  assert.equal(status.textContent, '');
  paste();
  assert.ok(boxIsClosed());
  assert.ok(isFocused(field('title')));
  assert.ok(status.isConnected, 'the live region was there before its text');
  assert.match(status.textContent, /^The form is filled in from the pasted recipe\. Check it/);
});

const notes = () => [...screen.getByRole('status').querySelectorAll('li')].map((li) => li.textContent);

test('after filling, the form is scrolled to the top once the box has closed', async () => {
  renderForm(filled(DRAFT));
  const scroller = document.querySelector('.form-scroll');
  const scrolls = [];
  Object.defineProperty(scroller, 'scrollTop', {
    set: (top) => scrolls.push({ top, boxClosed: boxIsClosed(), message: screen.getByRole('status').textContent !== '' }),
  });
  let focusOptions;
  field('title').focus = function (options) {
    focusOptions = options;
    HTMLElement.prototype.focus.call(this, options);
  };
  paste();
  await waitFor(() => assert.deepEqual(scrolls, [{ top: 0, boxClosed: true, message: true }]));
  assert.deepEqual(focusOptions, { preventScroll: true });
  assert.ok(isFocused(field('title')));
});

const { prepTime, cookTime, servings, ...NO_NUMBERS } = DRAFT;
for (const [name, draft, note] of [
  ['prep, cook and servings', NO_NUMBERS, 'Not found in the recipe: prep time, cook time and servings. The numbers in the form are not from the recipe, so please check them.'],
  ['prep and servings', { ...NO_NUMBERS, cookTime }, 'Not found in the recipe: prep time and servings. The numbers in the form are not from the recipe, so please check them.'],
  ['servings', { ...NO_NUMBERS, prepTime, cookTime }, 'Not found in the recipe: servings. The number in the form is not from the recipe, so please check it.'],
]) {
  test(`a draft without ${name} says first that the form's numbers are not the recipe's`, () => {
    renderForm(filled(draft, ['No steps were found.']));
    paste();
    assert.deepEqual(notes(), [note, 'No steps were found.']);
  });
}

test('a number the user typed is not called a default, but one left by the last paste is', () => {
  const results = [DRAFT, NO_NUMBERS];
  renderForm(() => ({ ok: true, draft: results.shift(), warnings: [] }));
  paste();
  assert.deepEqual(notes(), [], 'a draft with all three numbers has no such note');
  type('cookTime', '50');
  paste();
  assert.deepEqual(notes(), [
    'Not found in the recipe: prep time and servings. The numbers in the form are not from the recipe, so please check them.',
  ]);
  assert.deepEqual([field('prepTime').value, field('cookTime').value, field('servings').value], ['10', '50', '4']);
});

const LINK_MESSAGE = "No recipe was found. A link on its own won't work: paste the recipe's text instead.";
for (const link of ['https://example.com/soup?id=1', ' www.example.com/soup\n', 'example.com']) {
  test(`only a web address (${link.trim()}) gets the message about links, from the real parser`, () => {
    renderForm(parsePastedRecipe);
    paste(link);
    assert.equal(screen.getByRole('alert').textContent, LINK_MESSAGE);
    assert.equal(field('title').value, '');
  });
}

test('text that only contains a link keeps the parser\'s own message', () => {
  renderForm(() => ({ ok: false, message: 'No recipe here.' }));
  paste('Soup from https://example.com/soup');
  assert.equal(screen.getByRole('alert').textContent, 'No recipe here.');
});

test('the parser warnings are listed with the result, until the box is opened again', () => {
  renderForm(filled(DRAFT, ['No servings were found.', 'The notes were shortened.']));
  paste();
  const items = [...screen.getByRole('status').querySelectorAll('li')].map((li) => li.textContent);
  assert.deepEqual(items, ['No servings were found.', 'The notes were shortened.']);
  fireEvent.click(openButton());
  assert.equal(screen.getByRole('status').textContent, '');
});

test('a partial draft replaces only its own fields, without asking about the others', () => {
  renderForm(filled({ title: 'Lentil Soup', steps: ['Simmer'] }));
  type('notes', 'My own note');
  type('ingredientItem', 'carrots');
  type('servings', '9');
  paste();
  assert.deepEqual(confirmQuestions, []);
  assert.equal(field('title').value, 'Lentil Soup');
  assert.deepEqual(values('step'), ['Simmer']);
  assert.equal(field('notes').value, 'My own note');
  assert.deepEqual(values('ingredientItem'), ['carrots']);
  assert.equal(field('servings').value, '9');
  assert.equal(field('category').value, 'Dinner');
});

test('fields the draft holds nothing for do not blank the form', () => {
  renderForm(filled({ title: 'Lentil Soup', notes: '', ingredients: [], steps: [' '] }));
  type('notes', 'My own note');
  type('ingredientItem', 'carrots');
  type('step', 'Chop');
  paste();
  assert.deepEqual(confirmQuestions, []);
  assert.equal(field('notes').value, 'My own note');
  assert.deepEqual(values('ingredientItem'), ['carrots']);
  assert.deepEqual(values('step'), ['Chop']);
});

test('typed values are asked about first, and declining keeps them and the pasted text', () => {
  renderForm(filled(DRAFT));
  type('title', 'My Soup');
  type('ingredientAmount', '3'); // Save would drop a row without a name, but it was typed.
  paste('my recipe');
  assert.deepEqual(confirmQuestions, [
    'Replace what you have already entered (title, ingredients) with the pasted recipe?',
  ]);
  assert.equal(field('title').value, 'My Soup');
  assert.equal(field('notes').value, '', 'nothing at all was filled in');
  assert.deepEqual(values('ingredientAmount'), ['3']);
  assert.equal(pasteBox().value, 'my recipe');
});

test('typed values are replaced once the user confirms', () => {
  renderForm(filled(DRAFT));
  type('title', 'My Soup');
  confirmAnswer = true;
  paste();
  assert.equal(confirmQuestions.length, 1);
  assert.equal(field('title').value, 'Lentil Soup');
  assert.ok(boxIsClosed());
});

test('a filled-in draft counts as an unsaved change', () => {
  const { closed } = renderForm(filled({ title: 'Lentil Soup' }));
  paste();
  fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
  assert.deepEqual(confirmQuestions, ['Discard your changes to this recipe?']);
  assert.deepEqual(closed, []);
});

test('filling in the form clears an earlier title error', async () => {
  renderForm(filled(DRAFT));
  fireEvent.submit(document.querySelector('form'));
  await screen.findByText('Please enter a recipe title.');
  paste();
  assert.ok(screen.queryByText('Please enter a recipe title.') === null);
});

test('a failure shows its message, keeps the pasted text and leaves the form alone', () => {
  renderForm(() => ({ ok: false, message: 'No recipe here.' }));
  type('title', 'My Soup');
  paste('not a recipe');
  assert.equal(screen.getByRole('alert').textContent, 'No recipe here.');
  assert.equal(pasteBox().value, 'not a recipe');
  assert.ok(isFocused(pasteBox()));
  assert.equal(field('title').value, 'My Soup');
  assert.equal(screen.getByRole('status').textContent, '');
});

test('a failure is scrolled into view, and focusing the text does not scroll it away', async () => {
  const realScrollIntoView = Element.prototype.scrollIntoView;
  const scrolledTo = [];
  Element.prototype.scrollIntoView = function () {
    scrolledTo.push(this.textContent);
  };
  try {
    renderForm(() => ({ ok: false, message: 'No recipe here.' }));
    fireEvent.click(openButton());
    let focusOptions;
    pasteBox().focus = function (options) {
      focusOptions = options;
      HTMLElement.prototype.focus.call(this, options);
    };
    paste('not a recipe');
    await waitFor(() => assert.deepEqual(scrolledTo, ['No recipe here.']));
    assert.deepEqual(focusOptions, { preventScroll: true });
  } finally {
    Element.prototype.scrollIntoView = realScrollIntoView;
  }
});

test('a draft with nothing in it is a failure, not a filled-in form', () => {
  renderForm(filled({}));
  paste();
  assert.equal(screen.getByRole('alert').textContent, 'No recipe was found in that text.');
});

test('blank text is refused before parsing', () => {
  const { parsed } = renderForm(filled(DRAFT));
  paste('  \n ');
  assert.equal(screen.getByRole('alert').textContent, 'Paste a recipe first.');
  assert.deepEqual(parsed, []);
});

const TWO_MB = 2 * 1024 * 1024;
for (const [name, text] of [
  ['one character over 2 MB', 'a'.repeat(TWO_MB + 1)],
  // Fewer than 2 M characters, but 3 bytes each in UTF-8.
  ['over 2 MB only when counted in bytes', '\u20ac'.repeat(TWO_MB / 2)],
]) {
  test(`text ${name} is refused before parsing`, () => {
    const { parsed } = renderForm(filled(DRAFT));
    paste(text);
    assert.equal(
      screen.getByRole('alert').textContent,
      'That is more than 2 MB of text. Paste only the part with the recipe.'
    );
    assert.equal(parsed.length, 0);
    assert.equal(field('title').value, '');
  });
}

test('text of exactly 2 MB is read', () => {
  const { parsed } = renderForm(filled(DRAFT));
  paste('a'.repeat(TWO_MB));
  assert.equal(parsed.length, 1);
  assert.equal(field('title').value, 'Lentil Soup');
});

test('a parser that throws gives a plain message, and the report leaves out the pasted text', () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  renderForm((text) => {
    throw new SyntaxError(`Unexpected token in "${text}"`, { cause: text });
  });
  paste('grandmas secret');
  assert.equal(
    screen.getByRole('alert').textContent,
    'Something went wrong reading that recipe. Your text is still here, and the form was not changed.'
  );
  assert.equal(pasteBox().value, 'grandmas secret');
  assert.equal(logged.length, 1);
  const [context, error] = logged[0];
  assert.match(context, /Read pasted recipe/);
  assert.equal(error.message, 'Reading the recipe threw SyntaxError.');
  assert.doesNotMatch(`${context} ${error.message} ${error.stack} ${error.cause}`, /grandmas/);
});

test('opening the box puts focus in it; Cancel closes it, drops the text and returns focus', () => {
  const { parsed, closed } = renderForm(filled(DRAFT));
  assert.equal(openButton().getAttribute('aria-expanded'), 'false');
  fireEvent.click(openButton());
  assert.equal(openButton().getAttribute('aria-expanded'), 'true');
  assert.ok(isFocused(pasteBox()));
  fireEvent.change(pasteBox(), { target: { value: 'my recipe' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel pasting' }));
  assert.ok(boxIsClosed());
  assert.ok(isFocused(openButton()));
  fireEvent.click(openButton());
  assert.equal(pasteBox().value, '');
  assert.deepEqual([parsed, closed], [[], []]);
});

test('Escape in the box closes the box, not the form', () => {
  const { closed } = renderForm(filled(DRAFT));
  fireEvent.click(openButton());
  fireEvent.keyDown(pasteBox(), { key: 'Escape' });
  assert.ok(boxIsClosed());
  assert.deepEqual(closed, []);
  fireEvent.keyDown(openButton(), { key: 'Escape' });
  assert.deepEqual(closed, ['cancel'], 'the next Escape closes the form as usual');
});

test('Escape on the open button closes an open box, not the form', () => {
  const { closed } = renderForm(filled(DRAFT));
  fireEvent.click(openButton());
  openButton().focus();
  fireEvent.keyDown(openButton(), { key: 'Escape' });
  assert.ok(boxIsClosed());
  assert.deepEqual(closed, []);
});

// A second paste that says much less than the first, as a sparse page does.
const SPARSE = { title: 'Lemon Cake', steps: ['Bake'] };
/** Gives each result in turn, one per paste. */
const inTurn = (...results) => () => results.shift();
const draftResult = (draft) => ({ ok: true, draft, warnings: [] });
const allValues = () =>
  [...document.querySelectorAll('.form-scroll [name]:not([name="pastedRecipe"])')].map((el) => `${el.name}=${el.value}`);
/** What saving the sparse draft alone sends: the form's opening values for everything else. */
const SPARSE_SAVED = {
  title: 'Lemon Cake',
  description: '',
  category: 'Dinner',
  difficulty: 'Medium',
  prepTime: 10,
  cookTime: 20,
  servings: 4,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: [],
  steps: ['Bake'],
  notes: '',
  imageUrl: '',
  sourceUrl: '',
};
const pressCreate = () => fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));

test('a second paste leaves nothing of the first behind, and does not ask', async () => {
  const { saved } = renderForm(inTurn(draftResult(DRAFT), draftResult(SPARSE)));
  paste();
  paste();
  assert.deepEqual(confirmQuestions, []);
  pressCreate();
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0], SPARSE_SAVED);
});

test('a sparse paste after the same recipe pasted twice still leaves nothing behind', async () => {
  const { saved } = renderForm(inTurn(draftResult(DRAFT), draftResult(DRAFT), draftResult(SPARSE)));
  paste();
  paste();
  paste();
  assert.deepEqual(confirmQuestions, []);
  pressCreate();
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0], SPARSE_SAVED);
});

const { notes: _notes, ...NO_NOTES } = DRAFT;
const { ingredients: _ingredients, ...NO_INGREDIENTS } = NO_NOTES;
const { steps: _steps, ...NO_STEPS } = NO_NOTES;
const { steps: _noSteps, ...NO_LISTS } = NO_INGREDIENTS;
for (const [name, draft, note] of [
  ['ingredients', NO_INGREDIENTS, 'The ingredients already in the form were kept, because none were found in the pasted recipe.'],
  ['steps', NO_STEPS, 'The steps already in the form were kept, because none were found in the pasted recipe.'],
  ['ingredients and steps', NO_LISTS, 'The ingredients and steps already in the form were kept, because none were found in the pasted recipe.'],
]) {
  test(`${name} typed from scratch and kept by the first paste are named too`, () => {
    confirmAnswer = true;
    renderForm(filled(draft));
    type('ingredientItem', 'carrots');
    type('step', 'Chop');
    paste();
    assert.ok(notes().includes(note), notes().join(' | '));
  });

  test(`edited lists kept by a paste without ${name} are named; an unedited or replaced one is not`, () => {
    confirmAnswer = true; // The list the second paste does have replaces the edited one.
    renderForm(inTurn(draftResult(DRAFT), draftResult(draft), draftResult(draft)));
    paste();
    type('ingredientItem', 'red lentils');
    type('step', 'Rinse twice');
    type('notes', 'My own note');
    paste();
    assert.deepEqual(notes(), [note]);
    assert.equal(field('notes').value, 'My own note', 'another kept field, which is not named');
    assert.deepEqual(values('ingredientItem'), draft.ingredients ? ['lentils', 'salt'] : ['red lentils', 'salt']);
    assert.deepEqual(values('step'), draft.steps ? ['Rinse', 'Simmer'] : ['Rinse twice', 'Simmer']);
  });
}

test('an unedited list from the last paste is not named as kept', () => {
  renderForm(inTurn(draftResult(DRAFT), draftResult(NO_INGREDIENTS)));
  paste();
  paste();
  assert.deepEqual(notes(), []);
  assert.deepEqual(values('ingredientItem'), ['']);
});

test('a pasted value the user edited is kept by a second paste without that field', async () => {
  const { saved } = renderForm(inTurn(draftResult(DRAFT), draftResult(SPARSE)));
  paste();
  type('notes', 'Freezes well. Add lemon.');
  paste();
  assert.deepEqual(confirmQuestions, []);
  pressCreate();
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0], { ...SPARSE_SAVED, notes: 'Freezes well. Add lemon.' });
});

test('an edited pasted value the second paste would replace is asked about; declining changes nothing', () => {
  renderForm(inTurn(draftResult(DRAFT), draftResult(SPARSE)));
  paste();
  type('title', 'My Lentil Soup');
  const before = allValues();
  paste();
  assert.deepEqual(confirmQuestions, ['Replace what you have already entered (title) with the pasted recipe?']);
  assert.deepEqual(allValues(), before);
});

test('a second paste that fails leaves the first one in the form', () => {
  renderForm(inTurn(draftResult(DRAFT), { ok: false, message: 'No recipe here.' }));
  paste();
  const before = allValues();
  paste();
  assert.equal(screen.getByRole('alert').textContent, 'No recipe here.');
  assert.deepEqual(allValues(), before);
});

test('a value typed the same as the first paste stays the user\'s after a second one', () => {
  renderForm(inTurn(draftResult(DRAFT), draftResult(SPARSE)));
  type('notes', DRAFT.notes);
  paste();
  paste();
  assert.equal(field('notes').value, DRAFT.notes);
  assert.equal(field('description').value, '');
});

for (const [name, draft] of [
  ['a list that is not a list', { title: 'Soup', tags: 'secret soup' }],
  ['a text that is not text', { title: 5, steps: ['Simmer'] }],
]) {
  test(`a draft with ${name} shows the plain message and changes nothing`, () => {
    const logged = [];
    console.error = (...args) => logged.push(args);
    renderForm(filled(draft));
    const before = allValues();
    fireEvent.click(openButton());
    paste();
    assert.match(screen.getByRole('alert').textContent, /^Something went wrong reading that recipe\./);
    assert.deepEqual(allValues(), before);
    assert.equal(logged.length, 1);
    assert.equal(logged[0][1].message, 'Reading the recipe threw TypeError.');
  });
}

test('Create Recipe ignores unused text in the open box', async () => {
  const { parsed, saved } = renderForm(filled(DRAFT));
  type('title', 'Lemon Cake');
  type('step', 'Bake');
  fireEvent.click(openButton());
  fireEvent.change(pasteBox(), { target: { value: 'unused text' } });
  pressCreate();
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0], SPARSE_SAVED);
  assert.deepEqual(parsed, []);
});

test('the pasted text is dropped once it has been used', () => {
  renderForm(filled(DRAFT));
  paste('my recipe');
  fireEvent.click(openButton());
  assert.equal(pasteBox().value, '');
});

test('pasting is not offered when editing a recipe', () => {
  const stored = { ...DRAFT, id: 'r-1', userId: 'u', rating: 0, favorite: false };
  renderForm(filled(DRAFT), { ...stored, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  assert.ok(field('title'), 'the form is there');
  assert.ok(screen.queryByRole('button', { name: 'Paste a recipe' }) === null);
});

test('without a parser given, the form uses the real one', () => {
  render(h(RecipeFormModal, { initial: null, saving: false, onCancel: () => {}, onSubmit: async () => {} }));
  paste(JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: 'Lentil Soup',
    recipeIngredient: ['2 cups lentils'],
    recipeInstructions: ['Rinse', 'Simmer'],
  }));
  assert.equal(field('title').value, 'Lentil Soup');
  assert.deepEqual(values('ingredientItem'), ['lentils']);
  assert.deepEqual(values('step'), ['Rinse', 'Simmer']);
});

test('markup in the draft, the warnings and the message is shown as plain text', () => {
  const markup = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
  let result = { ok: false, message: markup };
  renderForm(() => result);
  paste(markup);
  assert.equal(screen.getByRole('alert').textContent, markup);
  result = { ok: true, draft: { title: markup, notes: markup, steps: [markup] }, warnings: [markup] };
  pressFill();
  assert.equal(field('title').value, markup);
  assert.equal(field('notes').value, markup);
  assert.deepEqual(values('step'), [markup]);
  // The first note is the form's own, about the numbers this draft lacks.
  assert.equal(notes().length, 2);
  assert.equal(notes()[1], markup);
  assert.equal(document.querySelectorAll('img, script').length, 0);
});
