// "Add from recipes" on the shopping list screen: the dialog's states, choosing recipes and their
// servings, the search, how it closes and where focus goes, and what is passed on to be added.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { ShoppingListView } from '../src/components/ShoppingListView.tsx';
import { KITCHEN_LIMITS } from '../src/types/kitchen.ts';
import { RECIPES_NOT_LOADED_MESSAGE } from '../src/utils/mealPlan.ts';

const noop = () => undefined;
const ingredient = (item, i) => ({ id: `i${i}`, amount: '1', unit: 'cup', item });
const recipe = (title, servings, ...items) => ({
  id: title.toLowerCase(),
  userId: 'u',
  title,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 0,
  cookTime: 0,
  servings,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: items.map(ingredient),
  steps: [],
  notes: '',
  createdAt: '',
  updatedAt: '',
});
const SOUP = recipe('Soup', 4, 'stock', 'leeks');
const CAKE = recipe('Cake', 8, 'flour', 'sugar', 'eggs');
const BREAD = recipe('Bread', 0, 'flour');
const WATER = recipe('Water', 2);
// Not in the order they are listed in.
const ALL = [SOUP, WATER, CAKE, BREAD];
const lines = (count) =>
  Array.from({ length: count }, (_, i) => ({ id: `stored-${i}`, amount: '', unit: '', item: `thing ${i}`, checked: false, sources: [] }));

let added; // Every call of onAddRecipes.
let setRecipes; // Changes the recipes as a refresh, or another device, would.
let setItems; // Changes the list under the open dialog, as another device would.
let setStatus; // 'loading' or 'failed': the list is loaded again, as after a conflict with another device.
let realGetClientRects;

beforeEach(() => {
  added = [];
  // happy-dom lays nothing out, so useDialogFocus would find no visible control.
  realGetClientRects = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = () => [{}];
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.getClientRects = realGetClientRects;
});

function Harness({ items, recipes, ready }) {
  const [value, setValue] = useState({ items });
  const [known, setKnown] = useState({ recipes, ready });
  setRecipes = (next, nowReady = true) => act(() => setKnown({ recipes: next, ready: nowReady }));
  setItems = (next) => act(() => setValue({ items: next }));
  const [status, setListStatus] = useState('ready');
  setStatus = (next) => act(() => setListStatus(next));
  const list = { value, status, saving: false, problem: null, update: setValue, reload: noop };
  return h(ShoppingListView, {
    list,
    recipes: known.recipes,
    recipesReady: known.ready,
    onAddRecipes: (additions) => added.push(additions),
    notify: noop,
  });
}

const show = ({ items = [], recipes = ALL, ready = true } = {}) => render(h(Harness, { items, recipes, ready }));
const button = (name) => screen.getByRole('button', { name });
const opener = () => button('Add from recipes');
const dialog = () => screen.queryByRole('dialog');
const inside = () => within(screen.getByRole('dialog', { name: 'Add ingredients from recipes' }));
/** A recipe's checkbox, by its whole name: the title, chosen or not. */
const box = (name) => inside().getByRole('checkbox', { name });
/** What a screen reader says after the name: the text the checkbox is described by, or null. */
const described = (name) => {
  const ids = box(name).getAttribute('aria-describedby');
  return ids === null ? null : ids.split(' ').map((id) => document.getElementById(id).textContent).join(' ');
};
const search = () => inside().queryByLabelText('Search your recipes');
const type = (value) => fireEvent.change(search(), { target: { value } });
/** Each row as it is read: its title and what stands beside it. */
const rows = () => inside().getAllByRole('checkbox').map((el) => el.closest('label').textContent);
/** What is said above the recipes, and what is said beside the buttons. */
const statuses = () => inside().getAllByRole('status').map((el) => el.textContent);
const summary = () => statuses().at(-1);
const servings = (title) => inside().queryByRole('group', { name: `Servings for ${title}` });
const servingsText = (title) => servings(title).querySelector('strong').textContent;
const more = (title) => within(servings(title)).getByRole('button', { name: 'Increase servings' });
const fewer = (title) => within(servings(title)).getByRole('button', { name: 'Decrease servings' });
/** The list's own announcements; what was added is told by the app's message instead. */
const said = () => document.querySelector('.sr-only[aria-live="polite"]').textContent;
const clickOn = (element) => fireEvent.click(element, { detail: 1 });
const escape = () => fireEvent.keyDown(document.activeElement, { key: 'Escape' });

/** Focuses the control and presses it as a keyboard does: Space on a checkbox arrives as a click. */
function press(element) {
  act(() => element.focus());
  assert.ok(document.activeElement === element, 'the control can take focus');
  fireEvent.click(element);
}

function open() {
  press(opener());
  return screen.getByRole('dialog', { name: 'Add ingredients from recipes' });
}

test('the button opens a modal dialog in the list, outside its fieldset, with the recipes A to Z', () => {
  show();
  const opened = open();
  assert.equal(opened.getAttribute('aria-modal'), 'true');
  assert.ok(opened.closest('section.shopping') !== null && opened.closest('fieldset') === null);
  assert.ok(opened.closest('.no-print') !== null, 'not on the printed page');
  assert.ok(document.activeElement === search(), 'the search has focus');
  assert.equal(search().type, 'search');
  // Bread was saved without servings: nothing is said of them, least of all "Serves 0".
  assert.deepEqual(rows(), ['Bread', 'Cake Serves 8', 'Soup Serves 4', 'Water No ingredients']);
  assert.ok(inside().getByRole('list', { name: 'Recipes' }));
  assert.deepEqual(statuses(), ['4 recipes', 'No recipes chosen.']);
  assert.ok(button('Add to list').disabled, 'there is nothing to add yet');
  assert.ok(box('Water').disabled && !box('Soup').disabled, 'only a recipe with ingredients can be chosen');
});

test('a checkbox is named by the title alone, chosen or not, and described by what stands beside it', () => {
  show();
  open();
  const names = () => inside().getAllByRole('checkbox').map((el) => document.getElementById(el.getAttribute('aria-labelledby')).textContent);
  assert.deepEqual(names(), ['Bread', 'Cake', 'Soup', 'Water']);
  assert.deepEqual(['Bread', 'Cake', 'Soup', 'Water'].map(described), [null, 'Serves 8', 'Serves 4', 'No ingredients']);
  // As a screen reader finds it: by that name, with that description.
  assert.ok(inside().getByRole('checkbox', { name: 'Soup', description: 'Serves 4' }));
  assert.ok(inside().getByRole('checkbox', { name: 'Water', description: 'No ingredients' }).disabled);
  assert.equal(inside().queryByRole('checkbox', { name: /Serves|No ingredients/ }), null, 'the note is in no name');

  press(box('Soup'));
  press(box('Bread'));
  assert.deepEqual(names(), ['Bread', 'Cake', 'Soup', 'Water'], 'choosing a recipe does not rename it');
  // The servings of Soup are now in the group beside it; Bread has none to change.
  assert.deepEqual(['Bread', 'Cake', 'Soup'].map(described), ['Amounts as written', 'Serves 8', null]);
  assert.ok(inside().getByRole('checkbox', { name: 'Bread', description: 'Amounts as written' }).checked);
  assert.ok(!inside().getByText('Amounts as written').closest('label').textContent.includes('Serves'));
});

test('a chosen recipe gets its own servings, which go up and down but not below 1', () => {
  show();
  open();
  assert.equal(servings('Soup'), null);
  press(box('Soup'));
  assert.ok(box('Soup').checked);
  assert.equal(servingsText('Soup'), '4 servings');
  assert.equal(servings('Soup').querySelector('strong').getAttribute('aria-live'), 'polite');
  assert.equal(summary(), '1 recipe chosen, 2 ingredients.');
  assert.ok(!button('Add to list').disabled);

  press(more('Soup'));
  assert.equal(servingsText('Soup'), '5 servings');
  for (let i = 0; i < 6; i++) press(fewer('Soup'));
  assert.equal(servingsText('Soup'), '1 serving');
  assert.ok(box('Soup').checked, 'the buttons do not take the recipe out');

  press(box('Soup'));
  assert.equal(servings('Soup'), null);
  assert.deepEqual([rows()[2], summary()], ['Soup Serves 4', 'No recipes chosen.']);
  assert.ok(button('Add to list').disabled);
});

test('the servings do not go above 100', () => {
  show({ recipes: [recipe('Feast', 99, 'ham')] });
  open();
  press(box('Feast'));
  press(more('Feast'));
  press(more('Feast'));
  assert.equal(servingsText('Feast'), '100 servings');
  press(button('Add to list'));
  assert.equal(added[0][0].factor, 100 / 99);
});

test('a search hides recipes without taking them out, and keeps their servings', () => {
  show();
  open();
  press(box('Soup'));
  press(more('Soup'));
  press(more('Soup'));
  type('sugar');
  assert.deepEqual(rows(), ['Cake Serves 8']);
  assert.deepEqual(statuses(), ['1 recipe', '1 recipe chosen, 2 ingredients.']);
  press(box('Cake'));
  type('zzz');
  assert.deepEqual(inside().queryAllByRole('checkbox'), []);
  assert.deepEqual(statuses(), ['No recipes match your search.', '2 recipes chosen, 5 ingredients.']);
  type('');
  assert.deepEqual(rows(), ['Bread', 'Cake', 'Soup', 'Water No ingredients']);
  assert.equal(servingsText('Soup'), '6 servings');
});

test('Escape first empties the search, then closes; nothing is added and focus goes back to the button', () => {
  let reached = 0;
  const underneath = (e) => {
    if (e.key === 'Escape') reached++;
  };
  show();
  open();
  press(box('Soup'));
  type('so');
  act(() => search().focus());
  window.addEventListener('keydown', underneath);
  try {
    escape();
    assert.ok(dialog() !== null, 'the dialog is still open');
    assert.equal(search().value, '');
    assert.ok(box('Soup').checked, 'what was chosen is kept');
    escape();
  } finally {
    window.removeEventListener('keydown', underneath);
  }
  assert.equal(dialog(), null);
  assert.ok(document.activeElement === opener(), 'the button has focus');
  assert.deepEqual([added, reached], [[], 0]);

  open();
  assert.deepEqual([rows()[2], summary()], ['Soup Serves 4', 'No recipes chosen.'], 'the choice was thrown away');
});

test('Add to list passes the chosen recipes on, A to Z with their factors, and closes', () => {
  show({ items: lines(1) });
  open();
  // Soup before Cake: the order of choosing is not the order of adding.
  press(box('Soup'));
  press(more('Soup'));
  press(more('Soup'));
  press(box('Cake'));
  press(fewer('Cake'));
  press(button('Add to list'));
  assert.deepEqual(added, [
    [
      { recipe: CAKE, factor: 7 / 8 },
      { recipe: SOUP, factor: 6 / 4 },
    ],
  ]);
  assert.equal(dialog(), null);
  assert.ok(document.activeElement === opener(), 'the button has focus');
  assert.equal(said(), '', 'the list says nothing itself: the message tells what was added');
});

test('a recipe saved without servings is added as written, with nothing to count', () => {
  show();
  open();
  press(box('Bread'));
  assert.equal(rows()[0], 'Bread Amounts as written');
  assert.equal(servings('Bread'), null);
  assert.equal(summary(), '1 recipe chosen, 1 ingredient.');
  press(button('Add to list'));
  assert.deepEqual(added, [[{ recipe: BREAD, factor: 1 }]]);
});

const NOTHING_TO_CHOOSE = [
  ['recipes that are not loaded', { recipes: [], ready: false }, RECIPES_NOT_LOADED_MESSAGE],
  ['no recipes', { recipes: [] }, 'You have no recipes yet. Add one under Recipes first.'],
  ['a full list', { items: lines(KITCHEN_LIMITS.shoppingItems) }, 'The list is full. Clear the checked items or delete some first.'],
];
for (const [name, props, message] of NOTHING_TO_CHOOSE) {
  test(`with ${name}, the dialog says so and nothing can be chosen or added`, () => {
    show(props);
    const opened = open();
    assert.deepEqual(statuses(), [message, 'No recipes chosen.']);
    assert.equal(search(), null);
    assert.deepEqual([inside().queryByRole('list'), inside().queryAllByRole('checkbox')], [null, []]);
    assert.ok(button('Add to list').disabled);
    assert.ok(opened.contains(document.activeElement), 'focus is in the dialog');
    // The search is not there to be emptied first.
    escape();
    assert.equal(dialog(), null);
  });
}

test('the recipes can be chosen once they have arrived', () => {
  show({ recipes: [], ready: false });
  open();
  setRecipes(ALL);
  assert.equal(statuses()[0], '4 recipes');
  press(box('Soup'));
  assert.ok(!button('Add to list').disabled);
});

test('a click outside closes only while nothing is chosen; Cancel and Close always do', () => {
  show();
  open();
  clickOn(search());
  clickOn(dialog());
  assert.equal(dialog(), null, 'nothing was chosen');

  for (const close of ['Cancel', 'Close']) {
    open();
    press(box('Soup'));
    clickOn(dialog());
    assert.ok(box('Soup').checked, 'still open, and still chosen');
    press(button(close));
    assert.equal(dialog(), null, close);
    assert.ok(document.activeElement === opener(), 'the button has focus');
  }
  open();
  assert.equal(summary(), 'No recipes chosen.');
  assert.deepEqual(added, []);
});

test('a chosen recipe that is deleted meanwhile is dropped, and not chosen when it is back', () => {
  show();
  open();
  press(box('Soup'));
  press(box('Cake'));
  press(more('Cake'));
  setRecipes([CAKE, BREAD, WATER]);
  assert.equal(summary(), '1 recipe chosen, 3 ingredients.');
  setRecipes(ALL);
  assert.ok(!box('Soup').checked);

  // While they are loaded again none is known, and that is not taken for all being deleted.
  setRecipes([], false);
  assert.equal(statuses()[0], RECIPES_NOT_LOADED_MESSAGE);
  setRecipes(ALL);
  assert.equal(servingsText('Cake'), '9 servings');
  press(button('Add to list'));
  assert.deepEqual(added, [[{ recipe: CAKE, factor: 9 / 8 }]]);
});

test('it says when only some of the ingredients fit, and they can still be added', () => {
  show({ items: lines(KITCHEN_LIMITS.shoppingItems - 1) });
  open();
  press(box('Soup'));
  assert.equal(
    summary(),
    '1 recipe chosen, 2 ingredients. Only 1 fits, because the list is almost full. Clear the checked items or delete some to make room.'
  );
  press(button('Add to list'));
  assert.equal(added.length, 1);
});

test('"fit" for more than one ingredient that fits', () => {
  show({ items: lines(KITCHEN_LIMITS.shoppingItems - 2) });
  open();
  press(box('Cake'));
  assert.equal(
    summary(),
    '1 recipe chosen, 3 ingredients. Only 2 fit, because the list is almost full. Clear the checked items or delete some to make room.'
  );
  assert.ok(!button('Add to list').disabled);
});

test('when the list fills up under the dialog, it says the list is full and nothing can be added', () => {
  const full = 'The list is full. Clear the checked items or delete some first.';
  show({ items: lines(KITCHEN_LIMITS.shoppingItems - 1) });
  open();
  press(box('Soup'));
  assert.ok(!button('Add to list').disabled, 'one of its ingredients fits');

  setItems(lines(KITCHEN_LIMITS.shoppingItems));
  // The sentence of the dialog itself, not "Only 0 fit"; what was chosen is still counted.
  assert.deepEqual(statuses(), [full, `1 recipe chosen, 2 ingredients. ${full}`]);
  assert.ok(button('Add to list').disabled);
  assert.deepEqual(inside().queryAllByRole('checkbox'), []);

  // With room again, the recipe is still chosen and can be added.
  setItems(lines(KITCHEN_LIMITS.shoppingItems - 2));
  assert.deepEqual(statuses(), ['4 recipes', '1 recipe chosen, 2 ingredients.']);
  assert.ok(box('Soup').checked);
  press(button('Add to list'));
  assert.equal(added.length, 1);
});

test('when the list is no longer ready under the dialog, it closes and focus goes to the heading', () => {
  for (const status of ['loading', 'failed']) {
    show({ items: lines(1) });
    open();
    press(box('Soup'));
    assert.ok(dialog().contains(document.activeElement), 'focus is in the dialog');

    setStatus(status);
    assert.equal(screen.queryByRole('button', { name: 'Add from recipes' }), null, `${status}: the button that opened it is gone`);
    assert.equal(dialog(), null, `${status}: the dialog is closed`);
    // Not on nothing, which is where the page's body is.
    assert.ok(document.activeElement === screen.getByRole('heading', { name: 'Shopping list' }), `${status}: the heading has focus`);
    assert.deepEqual(added, [], 'nothing was added');

    // Ready again: it does not come back by itself, and opens as new.
    setStatus('ready');
    assert.equal(dialog(), null, `${status}: still closed`);
    open();
    assert.equal(summary(), 'No recipes chosen.');
    press(button('Cancel'));
    assert.ok(document.activeElement === opener(), 'the button has focus');
    cleanup();
  }
});

test('a title with markup in it is shown as the text it is', () => {
  const title = '<img src=x onerror="window.pwned = 1"> & <b>"Soup"</b>';
  show({ recipes: [recipe(title, 2, 'salt')] });
  const opened = open();
  assert.equal(described(title), 'Serves 2');
  press(box(title));
  assert.equal(opened.querySelectorAll('img, b, script').length, 0, 'no element was made of it');
  assert.equal(rows()[0], title);
  assert.ok(servings(title), 'nor of the name of its servings');
  assert.equal(window.pwned, undefined);
});

test('Tab goes through the controls in the order they are read, and stays in the dialog', () => {
  show();
  const opened = open();
  press(box('Cake'));
  const controls = [...opened.querySelectorAll('button, input')].filter((el) => !el.disabled);
  const labelOf = (el) => [...opened.querySelectorAll('label')].find((label) => label.contains(el) || (el.id !== '' && label.htmlFor === el.id));
  const named = controls.map((el) => el.getAttribute('aria-label') ?? (labelOf(el) ?? el).textContent.trim());
  assert.deepEqual(named, [
    'Close',
    'Search your recipes',
    'Bread',
    'Cake',
    'Decrease servings',
    'Increase servings',
    'Soup Serves 4',
    'Add to list',
    'Cancel',
  ]);
  assert.ok(controls.every((el) => el.tabIndex === 0), 'none is taken out of, or moved in, the order');

  act(() => controls.at(-1).focus());
  fireEvent.keyDown(document.activeElement, { key: 'Tab' });
  assert.ok(document.activeElement === controls[0], 'Tab went from Cancel to Close');
  fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey: true });
  assert.ok(document.activeElement === controls.at(-1), 'and Shift+Tab back');
});
