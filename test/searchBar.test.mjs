// The search box that holds the filters too: when its panel is open, what typing offers there, and
// how filters are added and removed. The real filter hook and toolbar, wired as App.tsx wires them.
// That the panel lies over the recipes needs a browser: e2e/searchBar.spec.ts.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeToolbar } from '../src/components/RecipeToolbar.tsx';
import { useRecipeFilters } from '../src/hooks/useRecipeFilters.ts';
import { matchingNames, nameAtEnd, withoutTyped } from '../src/utils/filterChoices.ts';

const realMatchMedia = window.matchMedia;
afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
});

const recipe = (title, category, tags = [], favorite = false) => ({
  id: title,
  title,
  description: '',
  category,
  favorite,
  rating: 0,
  prepTime: 0,
  cookTime: 0,
  tags,
  ingredients: [],
  updatedAt: '2026-01-01T00:00:00Z',
});
const RECIPES = [
  recipe('Pasta bake', 'Dinner', ['gluten free'], true),
  recipe('Pasta salad', 'Lunch'),
  recipe('Roast', 'Dinner', ['christmas']),
  recipe('Trifle', 'Dessert', ["new year's", '4th of july']),
];

function Recipes() {
  const filters = useRecipeFilters(RECIPES);
  return h('div', null, [
    h(RecipeToolbar, {
      key: 'toolbar',
      displayName: 'Alex',
      recipeCount: RECIPES.length,
      favoriteCount: filters.favoriteCount,
      search: filters.search,
      onSearchChange: filters.setSearch,
      category: filters.category,
      onCategoryChange: filters.setCategory,
      holiday: filters.holiday,
      holidays: filters.holidays,
      onHolidayChange: filters.setHoliday,
      favoritesOnly: filters.favoritesOnly,
      onToggleFavoritesOnly: filters.toggleFavoritesOnly,
      sortBy: filters.sortBy,
      onSortChange: filters.setSortBy,
    }),
    h('ul', { key: 'list' }, filters.filteredRecipes.map(({ id }) => h('li', { key: id }, id))),
    h('button', { key: 'other' }, 'Elsewhere'),
  ]);
}

const field = () => screen.getByRole('searchbox', { name: 'Search recipes' });
const panel = () => screen.queryByRole('group', { name: 'Filter recipes' });
const isOpen = () => panel() !== null;
const offered = () => (isOpen() ? within(panel()).getAllByRole('button').map((b) => b.textContent) : []);
const choice = (name) => within(panel()).getByRole('button', { name });
const chips = () => screen.queryAllByRole('button', { name: /^Remove .+ filter$/ }).map((chip) => chip.textContent);
const chip = (name) => screen.getByRole('button', { name: `Remove ${name} filter` });
const shown = () => screen.queryAllByRole('listitem').map((item) => item.textContent).sort();
const type = (value) => fireEvent.change(field(), { target: { value } });
const key = (element, name, init) => fireEvent.keyDown(element, { key: name, ...init });
// Booleans, not elements: a failing assert on a DOM node inspects its whole graph.
const focusIsOn = (element) => document.activeElement === element;
/** As a browser does it: the pressed button has focus. */
function press(element) {
  fireEvent.pointerDown(element);
  element.focus();
  fireEvent.click(element);
}
function open() {
  render(h(Recipes));
  press(field());
}

const TYPES = ['Breakfast', 'Lunch', 'Dinner', 'Dessert', 'Snack', 'Drink', 'Baking', 'Side'];

test('the panel opens with the field, and offers the types, favorites and the holidays in use', () => {
  render(h(Recipes));
  assert.ok(!isOpen());
  // By the keyboard: no press.
  act(() => field().focus());
  const groups = within(panel())
    .getAllByRole('group')
    .map((group) => [group.firstChild.textContent, within(group).getAllByRole('button').map((b) => b.textContent)]);
  assert.deepEqual(groups, [
    ['Type', TYPES],
    ['Show', ['Favorites', '30 min or less', 'Easy']],
    ['Holiday', ["New Year's", '4th of July', 'Christmas']],
  ]);
});

test('a chosen filter is a chip in the box, and pressing the chip removes it', () => {
  open();
  press(choice('Dinner'));
  assert.deepEqual(chips(), ['Dinner']);
  assert.deepEqual(shown(), ['Pasta bake', 'Roast']);
  assert.ok(!isOpen());
  assert.ok(focusIsOn(field()), 'the pressed button is gone, and focus is in the field');

  press(field());
  assert.equal(choice('Dinner').getAttribute('aria-pressed'), 'true');
  assert.equal(choice('Lunch').getAttribute('aria-pressed'), 'false');
  press(choice('Favorites'));
  assert.deepEqual(chips(), ['Dinner', 'Favorites']);
  assert.deepEqual(shown(), ['Pasta bake']);

  press(chip('Dinner'));
  assert.deepEqual(chips(), ['Favorites']);
  assert.ok(focusIsOn(field()), 'the chip is gone, and focus is in the field');
});

test('a group has one filter at a time: another replaces it, and the same one again removes it', () => {
  open();
  press(choice('Dinner'));
  press(field());
  press(choice('Christmas'));
  assert.deepEqual(shown(), ['Roast']);
  press(field());
  press(choice('Dessert'));
  assert.deepEqual(chips(), ['Dessert', 'Christmas']);
  press(field());
  press(choice("New Year's"));
  assert.deepEqual(chips(), ['Dessert', "New Year's"]);
  press(field());
  press(choice('Dessert'));
  assert.deepEqual(chips(), ["New Year's"]);
});

test('on a touch screen focus stays in the box but out of the field, which would open the keyboard', () => {
  window.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' });
  open();
  press(choice('Dinner'));
  const box = field().closest('[role="group"]');
  assert.ok(focusIsOn(box));
  assert.equal(box.getAttribute('tabindex'), '-1', 'without it a browser would not focus it');
  press(chip('Dinner'));
  assert.ok(focusIsOn(box));
});

test('typing searches at once and offers the names that start with the last words', () => {
  open();
  type('pasta');
  assert.deepEqual(shown(), ['Pasta bake', 'Pasta salad']);
  assert.ok(!isOpen(), 'no filter starts with it');
  type('pasta d');
  assert.deepEqual(offered(), ['Dinner', 'Dessert', 'Drink']);
  type('pasta di');
  press(choice('Dinner'));
  assert.equal(field().value, 'pasta ', 'only the word that chose the filter is gone');
  assert.deepEqual(chips(), ['Dinner']);
  assert.deepEqual(shown(), ['Pasta bake']);
});

test('a typed recipe type finds its recipes before it is chosen, as it is typed', () => {
  render(h(Recipes));
  type('pasta din');
  assert.deepEqual(shown(), ['Pasta bake']);
  type('dinner');
  assert.deepEqual(shown(), ['Pasta bake', 'Roast']);
  // Only from its start: "inner" is no way to ask for dinners.
  type('inner');
  assert.deepEqual(shown(), []);
});

test('tags search as before, and their words offer no filter', () => {
  open();
  type('#christmas');
  assert.deepEqual(shown(), ['Roast']);
  assert.deepEqual(offered(), []);
  type('#"gluten d');
  assert.deepEqual(offered(), []);
  type('#"gluten free"');
  assert.deepEqual(shown(), ['Pasta bake']);
  assert.deepEqual(chips(), []);
});

test('Enter chooses the filter that is typed in full, and nothing for a part of a name', () => {
  open();
  type('din');
  key(field(), 'Enter');
  assert.deepEqual([chips(), field().value], [[], 'din']);
  type('Pasta dinner');
  key(field(), 'Enter');
  assert.deepEqual([chips(), field().value], [['Dinner'], 'Pasta ']);
  type('dinner');
  key(field(), 'Enter');
  assert.deepEqual([chips(), field().value], [['Dinner'], ''], 'a chosen one is not undone by its name');
  type('new years');
  key(field(), 'Enter', { isComposing: true });
  assert.deepEqual(chips(), ['Dinner'], 'that Enter ends a word of the keyboard');
  key(field(), 'Enter');
  assert.deepEqual(chips(), ['Dinner', "New Year's"]);
});

test('Backspace removes the last filter only in an empty field, and not while it is held down', () => {
  open();
  press(choice('Dinner'));
  press(field());
  press(choice('Favorites'));
  type('a');
  key(field(), 'Backspace');
  assert.deepEqual(chips(), ['Dinner', 'Favorites']);
  type('');
  key(field(), 'Backspace', { repeat: true });
  assert.deepEqual(chips(), ['Dinner', 'Favorites']);
  key(field(), 'Backspace');
  assert.deepEqual(chips(), ['Dinner']);
  key(field(), 'Backspace');
  key(field(), 'Backspace');
  assert.deepEqual(chips(), []);
  assert.ok(focusIsOn(field()));
});

test('the first Escape only closes the panel, from the field or from a choice, and keeps the text', () => {
  open();
  type('d');
  // A browser empties a search field on an Escape that is not prevented.
  const first = createEvent.keyDown(field(), { key: 'Escape' });
  fireEvent(field(), first);
  assert.ok(first.defaultPrevented);
  assert.ok(!isOpen());
  assert.equal(field().value, 'd');
  const second = createEvent.keyDown(field(), { key: 'Escape' });
  fireEvent(field(), second);
  assert.ok(!second.defaultPrevented);

  press(field());
  choice('Dinner').focus();
  key(choice('Dinner'), 'Escape');
  assert.ok(!isOpen());
  assert.ok(focusIsOn(field()));
});

test('the panel closes when a press or focus goes elsewhere, and stays while focus moves within it', () => {
  open();
  type('d');
  choice('Dinner').focus();
  assert.ok(isOpen());
  fireEvent.pointerDown(choice('Dinner'));
  assert.ok(isOpen());
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
  assert.ok(!isOpen());

  press(field());
  assert.ok(isOpen());
  fireEvent.blur(field(), { relatedTarget: null });
  assert.ok(isOpen(), 'Safari takes focus from the field before the click that chooses');
  fireEvent.blur(field(), { relatedTarget: screen.getByRole('combobox', { name: 'Sort recipes' }) });
  assert.ok(!isOpen());
  assert.equal(field().value, 'd');
});

const NAMES = ['Dinner', 'Dessert', "New Year's", '4th of July', 'Side'];

test('the end of the text is matched to the start of a name, over several words too', () => {
  const cases = {
    '': NAMES,
    'soup ': NAMES,
    'soup de': ['Dessert'],
    'happy new y': ["New Year's"],
    'new year’s': ["New Year's"],
    '4th of ': ['4th of July'],
    inner: [],
    'dinner soup': [],
    '#di': [],
    '#"di ': [],
    "'": [],
  };
  for (const [text, names] of Object.entries(cases)) assert.deepEqual(matchingNames(text, NAMES), names, `“${text}”`);
});

test('only the typed name is taken out of the text', () => {
  assert.equal(withoutTyped('ham 4th of ju', '4th of July'), 'ham ');
  assert.equal(withoutTyped('dinner side', 'Side'), 'dinner ');
  assert.equal(withoutTyped('ham ', 'Dinner'), 'ham ', 'chosen from the full list');
  assert.equal(nameAtEnd('ham New Years ', NAMES), "New Year's");
  assert.equal(nameAtEnd('beside', NAMES), undefined);
});
