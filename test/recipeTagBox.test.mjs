// The recipe form's tag box, which is the search bar's box: what typing offers, how tags are added
// and removed by mouse and keyboard, and that typed text counts before it is added. Its holidays are
// in holidayTags.test.mjs, the tag limit in recipeFormTags.test.mjs.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';

const realConfirm = window.confirm;
const realMatchMedia = window.matchMedia;
let confirmQuestions;
beforeEach(() => {
  confirmQuestions = [];
  window.confirm = (message) => {
    confirmQuestions.push(message);
    return false;
  };
});
afterEach(() => {
  cleanup();
  window.confirm = realConfirm;
  window.matchMedia = realMatchMedia;
});

const KNOWN = ['Vegan', 'vegetarian', 'veggie bowl', 'vegetables', 'vegemite', 'veg', 'one-pot', 'crème'];

function renderForm(props = {}) {
  const saved = [];
  const closed = [];
  render(
    h(RecipeFormModal, {
      saving: false,
      knownTags: KNOWN,
      onCancel: () => closed.push('cancel'),
      onSubmit: async (input) => {
        saved.push(input);
      },
      ...props,
    })
  );
  return { saved, closed };
}

const field = () => screen.getByRole('textbox', { name: 'Tags' });
const box = () => screen.getByRole('group', { name: 'Chosen tags' });
const panel = () => screen.queryByRole('group', { name: 'Matching tags' });
const offered = () => (panel() ? within(panel()).getAllByRole('button').map((b) => b.textContent) : []);
const choice = (name) => within(panel()).getByRole('button', { name });
const picked = () =>
  within(box()).queryAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label').slice(7));
const type = (value) => fireEvent.change(field(), { target: { value } });
const typeTitle = (value) => fireEvent.change(document.querySelector('[name="title"]'), { target: { value } });
/** Whether the browser would do its own part, such as submitting on Enter. */
const key = (element, name, init) => fireEvent.keyDown(element, { key: name, ...init });
const pressButton = (name) => fireEvent.click(screen.getByRole('button', { name }));
// Booleans, not elements: a failing assert on a DOM node inspects its whole graph.
const focusIsOn = (element) => document.activeElement === element;
const focus = (element) => act(() => element.focus());
const announced = () => box().parentElement.querySelector('[aria-live="polite"]').textContent;

test('nothing is listed until something is typed, then at most five matches that are not picked', () => {
  renderForm();
  focus(field());
  assert.deepEqual(offered(), []);
  type('ve');
  assert.deepEqual(offered(), ['#Vegan', '#vegetarian', '#veggie bowl', '#vegetables', '#vegemite', 'Add "ve"']);
  type('veg');
  assert.deepEqual(offered(), ['#veg', '#Vegan', '#vegetarian', '#veggie bowl', '#vegetables'], 'the whole name is first');
  fireEvent.click(choice('#Vegan'));
  assert.deepEqual([picked(), field().value, offered()], [['vegan'], '', []]);
  type('vega');
  assert.deepEqual(offered(), ['Add "vega"']);
  type('  ');
  assert.deepEqual(offered(), []);
});

test('without tags of their own, the user is offered the holidays', () => {
  renderForm({ knownTags: undefined });
  type('h');
  assert.deepEqual(offered(), ['Halloween', 'Hanukkah', 'Add "h"']);
});

test('the choices are in the groups of the search bar, and show which part was typed', () => {
  renderForm({ knownTags: ['chicken'] });
  type('ch');
  const groups = within(panel()).getAllByRole('group').map((g) => [g.firstChild.textContent, g.querySelector('button').textContent]);
  assert.deepEqual(groups, [
    ['Tags', '#chicken'],
    ['Holiday', 'Christmas'],
    ['New', 'Add "ch"'],
  ]);
  assert.deepEqual([...panel().querySelectorAll('b')].map((b) => b.textContent), ['icken', 'ristmas']);
});

test('a tag there is already is not offered as new, and is added in the spelling it has', () => {
  renderForm();
  for (const [text, tag] of [
    ['#VEGAN', 'vegan'],
    ['Creme', 'crème'],
    [' one-pot ', 'one-pot'],
  ]) {
    type(text);
    assert.ok(!offered().some((name) => name.startsWith('Add')), text);
    key(field(), 'Enter');
    assert.equal(picked().at(-1), tag);
  }
  type('vegan');
  assert.deepEqual(offered(), [], 'it is picked');
  key(field(), 'Enter');
  assert.deepEqual([picked().length, field().value, announced()], [3, '', 'vegan is already added.']);
});

test("a '#' typed before a tag is not part of it, and alone is no tag", () => {
  renderForm();
  type('#Date Night');
  assert.deepEqual(offered(), ['Add "date night"']);
  key(field(), 'Enter');
  assert.deepEqual(picked(), ['date night']);
  type('#');
  assert.deepEqual([field().value, offered()], ['#', []]);
  key(field(), 'Enter');
  assert.deepEqual([picked(), field().value], [['date night'], '']);
  assert.doesNotMatch(announced(), /already/);
});

test('a tag with a comma in it, from an import, is not offered: it would become two', () => {
  renderForm({ knownTags: ['salt, pepper', 'salty'] });
  type('sal');
  assert.deepEqual(offered(), ['#salty', 'Add "sal"']);
});

test('Enter adds the typed text, not the first match, and never submits the form', async () => {
  const { saved } = renderForm();
  typeTitle('Soup');
  focus(field());
  type('Vegeta');
  assert.equal(key(field(), 'Enter'), false, 'the browser does not submit');
  assert.deepEqual([picked(), field().value], [['vegeta'], '']);
  assert.equal(key(field(), 'Enter'), false, 'nor from an empty field');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(saved, []);
  assert.ok(focusIsOn(field()));
});

test('a new tag is added with a press on Add', () => {
  renderForm();
  type('Date Night');
  fireEvent.click(choice('Add "date night"'));
  assert.deepEqual([picked(), field().value, announced()], [['date night'], '', 'Added date night.']);
});

test('a comma ends a tag, in pasted text too, and what follows the last one stays text', () => {
  renderForm();
  type('soup,');
  assert.deepEqual([picked(), field().value], [['soup'], '']);
  type('One pot, , SOUP,vegan, gluten f');
  assert.deepEqual([picked(), field().value], [['soup', 'one pot', 'vegan'], 'gluten f']);
  assert.equal(announced(), 'Added one pot, vegan.');
  type(',');
  type(', ,');
  assert.deepEqual([picked(), field().value], [['soup', 'one pot', 'vegan'], '']);
});

test('text that is typed and not added is saved', async () => {
  const { saved } = renderForm();
  typeTitle('Soup');
  type('soup, Weeknight ');
  assert.equal(field().value, 'Weeknight ');
  pressButton('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, ['soup', 'weeknight']);
});

test('a holiday that is typed and not added is saved as its tag, and a repeat is not saved twice', async () => {
  const { saved } = renderForm();
  typeTitle('Soup');
  type('vegan, New Years');
  pressButton('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].tags, ['vegan', "new year's"]);
  type('#Vegan');
  pressButton('Create Recipe');
  await waitFor(() => assert.equal(saved.length, 2));
  assert.deepEqual(saved[1].tags, ['vegan']);
});

test('typed text is an unsaved change, and no longer once it is deleted', () => {
  const { closed } = renderForm();
  type('soup');
  pressButton('Cancel');
  assert.deepEqual([confirmQuestions, closed], [['Discard your changes to this recipe?'], []]);
  type('');
  pressButton('Cancel');
  assert.deepEqual([confirmQuestions.length, closed], [1, ['cancel']]);
});

test('leaving the box adds what is typed; going to a chip or a choice in it, or to another window, does not', () => {
  renderForm();
  focus(field());
  type('soup,veg');
  focus(choice('#veg'));
  focus(screen.getByRole('button', { name: 'Remove soup' }));
  focus(field());
  assert.deepEqual([picked(), field().value], [['soup'], 'veg']);
  // The field stays the active element when the whole window loses focus.
  fireEvent.blur(field());
  assert.equal(field().value, 'veg');
  focus(document.querySelector('[name="title"]'));
  assert.deepEqual([picked(), field().value, offered()], [['soup', 'veg'], '', []]);
  assert.equal(announced(), 'Added veg.');
});

test('a press on a chip or a choice does not take focus from the field, which would add the text', () => {
  renderForm();
  type('soup,veg');
  assert.equal(fireEvent.mouseDown(choice('#Vegan')), false);
  assert.equal(fireEvent.mouseDown(screen.getByRole('button', { name: 'Remove soup' })), false);
  assert.equal(fireEvent.mouseDown(field()), true, 'the cursor can still be placed');
});

test('Backspace removes the last tag only in an empty field, and not while it is held down', () => {
  renderForm();
  focus(field());
  type('soup,vegan,a');
  key(field(), 'Backspace');
  assert.deepEqual(picked(), ['soup', 'vegan']);
  type('');
  key(field(), 'Backspace', { repeat: true });
  assert.deepEqual(picked(), ['soup', 'vegan']);
  key(field(), 'Backspace');
  assert.deepEqual([picked(), announced()], [['soup'], 'Removed vegan.']);
  key(field(), 'Backspace');
  key(field(), 'Backspace');
  assert.deepEqual(picked(), []);
  assert.ok(focusIsOn(field()));
});

test('the arrow keys go through the choices and back to the field', () => {
  renderForm({ knownTags: ['chicken', 'chili'] });
  focus(field());
  type('ch');
  key(field(), 'ArrowDown');
  assert.ok(focusIsOn(choice('#chicken')));
  key(document.activeElement, 'ArrowRight');
  assert.ok(focusIsOn(choice('#chili')));
  key(document.activeElement, 'ArrowDown');
  assert.ok(focusIsOn(choice('Christmas')));
  key(document.activeElement, 'ArrowDown');
  assert.ok(focusIsOn(choice('Add "ch"')));
  assert.equal(key(document.activeElement, 'Enter'), true, 'the browser presses the button');
  for (let i = 0; i < 3; i++) key(document.activeElement, 'ArrowUp');
  assert.ok(focusIsOn(field()));
  key(field(), 'ArrowDown');
  fireEvent.click(document.activeElement);
  assert.deepEqual([picked(), field().value], [['chicken'], '']);
  assert.ok(focusIsOn(field()), 'the pressed button is gone, and focus is in the field');
});

test('Escape closes only the list, from the field or from a choice; the next one goes to the form', () => {
  const { closed } = renderForm();
  focus(field());
  type('veg');
  key(field(), 'Escape');
  assert.deepEqual([offered(), field().value], [[], 'veg']);
  key(field(), 'ArrowDown');
  assert.ok(focusIsOn(choice('#veg')), 'the arrow opens it again');
  key(document.activeElement, 'Escape');
  assert.deepEqual(offered(), []);
  assert.ok(focusIsOn(field()));
  assert.deepEqual([confirmQuestions, closed], [[], []]);

  key(field(), 'Escape');
  assert.deepEqual([confirmQuestions, closed], [['Discard your changes to this recipe?'], []]);
  type('');
  key(field(), 'Escape');
  assert.deepEqual(closed, ['cancel']);
});

test('the clear button empties the text, not the tags, and gives focus back to the field', () => {
  renderForm();
  type('soup,');
  type('veg');
  pressButton('Clear typed text');
  assert.deepEqual([picked(), field().value], [['soup'], '']);
  assert.ok(focusIsOn(field()));
});

test('typing scrolls the form to the choices, then to the field, which counts more', () => {
  const original = Element.prototype.scrollIntoView;
  const scrolledTo = [];
  Element.prototype.scrollIntoView = function () {
    scrolledTo.push(this.getAttribute('aria-label') ?? this.getAttribute('name'));
  };
  try {
    renderForm();
    focus(field());
    assert.deepEqual(scrolledTo, []);
    type('veg');
    assert.deepEqual(scrolledTo, ['Matching tags', 'tags']);
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('while a word is being composed, no key or comma ends it', () => {
  const { closed } = renderForm();
  focus(field());
  const event = createEvent.input(field(), { target: { value: 'ra,men' } });
  Object.defineProperty(event, 'isComposing', { value: true });
  fireEvent(field(), event);
  assert.deepEqual([picked(), field().value], [[], 'ra,men']);
  assert.equal(key(field(), 'Enter', { isComposing: true }), false, 'nor does it submit');
  key(field(), 'Escape', { isComposing: true });
  assert.deepEqual([picked(), field().value, closed, confirmQuestions], [[], 'ra,men', [], []]);
  fireEvent.compositionEnd(field());
  assert.deepEqual([picked(), field().value], [['ra'], 'men']);
  // Safari's Enter that ended the word.
  key(field(), 'Enter', { keyCode: 229 });
  assert.equal(field().value, 'men');
  key(field(), 'Enter', { keyCode: 13 });
  assert.deepEqual(picked(), ['ra', 'men']);
});

test('removing a tag keeps focus in the box, the other tags and the typed text, and is announced', () => {
  renderForm();
  type('soup, vegan, quick, dr');
  const chip = screen.getByRole('button', { name: 'Remove vegan' });
  focus(chip);
  fireEvent.click(chip);
  assert.deepEqual([picked(), field().value, announced()], [['soup', 'quick'], 'dr', 'Removed vegan.']);
  assert.ok(focusIsOn(field()));

  window.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' });
  pressButton('Remove soup');
  assert.ok(focusIsOn(box()), 'on a touch screen the field would open the keyboard');
  assert.deepEqual([picked(), field().value], [['quick'], 'dr']);
});

test('hostile text is only text: in the list, in the box and in the message', () => {
  renderForm({ knownTags: ['<b>bold</b>'] });
  const hostile = '<img src=x onerror=alert(1)>';
  type(hostile);
  assert.deepEqual(offered(), [`Add "${hostile}"`]);
  key(field(), 'Enter');
  type('<b>');
  assert.deepEqual(offered(), ['#<b>bold</b>', 'Add "<b>"']);
  assert.deepEqual([picked(), announced()], [[hostile], `Added ${hostile}.`]);
  assert.equal(screen.getByRole('button', { name: `Remove ${hostile}` }).textContent, `#${hostile}`);
  assert.equal(document.querySelectorAll('img, script').length, 0);
});

test('a pasted recipe replaces the chips of the one pasted before, and asks about typed text', () => {
  const drafts = [
    { title: 'Pie', tags: ['dessert', 'fruit'] },
    { title: 'Ham', tags: ['pork'] },
    { title: 'Roast', tags: ['beef'] },
    { title: 'Roast', tags: ['beef'] },
  ];
  renderForm({ parsePasted: () => ({ ok: true, draft: drafts.shift(), warnings: [] }) });
  const paste = () => {
    if (!document.querySelector('[name="pastedRecipe"]')) pressButton('Paste a recipe');
    fireEvent.change(document.querySelector('[name="pastedRecipe"]'), { target: { value: 'some text' } });
    pressButton('Fill in the form');
  };
  paste();
  assert.deepEqual(picked(), ['dessert', 'fruit']);
  paste();
  assert.deepEqual([picked(), confirmQuestions], [['pork'], []]);

  type('quick');
  paste();
  assert.deepEqual(confirmQuestions, ['Replace what you have already entered (tags) with the pasted recipe?']);
  assert.deepEqual([picked(), field().value], [['pork'], 'quick']);
  window.confirm = () => true;
  paste();
  assert.deepEqual([picked(), field().value, offered()], [['beef'], '', []], 'the typed text is replaced too');
});
