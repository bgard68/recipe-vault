// What makes the search box smart: tags and quick filters to choose from, how many recipes it found,
// accents and a mistyped letter, and the arrow keys. The real filter hook and toolbar, as App.tsx wires
// them. What the box did before is in searchBar.test.mjs.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeToolbar } from '../src/components/RecipeToolbar.tsx';
import { toolbarFilters, useRecipeFilters } from '../src/hooks/useRecipeFilters.ts';

afterEach(() => {
  cleanup();
  mock.timers.reset();
});

const recipe = (title, tags = [], more = {}) => ({
  id: title,
  title,
  description: '',
  category: 'Dinner',
  difficulty: 'Medium',
  favorite: false,
  rating: 0,
  prepTime: 20,
  cookTime: 40,
  tags,
  ingredients: [],
  updatedAt: '2026-01-01T00:00:00Z',
  ...more,
});
const RECIPES = [
  recipe('Spaghetti', ['pasta', 'Weeknight'], { prepTime: 10, cookTime: 20 }),
  recipe('Jalapeño dip', ['#Gluten Free', 'party'], { difficulty: 'Easy', prepTime: 0, cookTime: 0, category: 'Snack' }),
  recipe('Lasagne', ['PASTA', 'christmas'], { cookTime: 11 }),
];

function Recipes({ recipes }) {
  const filters = useRecipeFilters(recipes);
  return h('div', null, [
    h(RecipeToolbar, { key: 'toolbar', displayName: 'Alex', recipeCount: recipes.length, ...toolbarFilters(filters) }),
    h('ul', { key: 'list' }, filters.filteredRecipes.map(({ id }) => h('li', { key: id }, id))),
    h('button', { key: 'clear', onClick: filters.clearFilters }, 'Clear'),
    h('button', { key: 'reset', onClick: filters.resetFilters }, 'Sign out'),
    h('button', { key: 'show', onClick: () => filters.showRecipe(recipe('Soup')) }, 'Save'),
  ]);
}

const field = () => screen.getByRole('searchbox', { name: 'Search recipes' });
const show = (recipes = RECIPES) => {
  render(h(Recipes, { recipes }));
  act(() => field().focus());
};
const panel = () => screen.getByRole('group', { name: 'Filter recipes' });
const offered = (group) => {
  const found = within(panel()).queryByRole('group', { name: group });
  return found === null ? [] : within(found).getAllByRole('button').map((b) => b.textContent);
};
const allOffered = () => within(panel()).getAllByRole('button').map((b) => b.textContent);
const type = (value) => fireEvent.change(field(), { target: { value } });
const key = (name) => fireEvent.keyDown(document.activeElement, { key: name });
const choose = (name) => {
  fireEvent.click(field());
  fireEvent.click(within(panel()).getByRole('button', { name }));
};
const chips = () => screen.queryAllByRole('button', { name: /^Remove .+ filter$/ }).map((chip) => chip.textContent);
const shown = () => screen.queryAllByRole('listitem').map((item) => item.textContent).sort();
const counts = () => document.querySelector('.hero-subtitle').textContent;

test('the box says that tags can be searched, and offers them once each, the most used first', () => {
  show();
  assert.match(field().placeholder, /#tag/);
  // Not the holiday, which has a group of its own.
  assert.deepEqual(offered('Tags'), ['#pasta', '#Gluten Free', '#party', '#Weeknight']);
  assert.deepEqual(offered('Holiday'), ['Christmas']);
});

test('chosen tags are chips that must all match, and are undone from the panel or the box', () => {
  show();
  choose('#pasta');
  assert.deepEqual(shown(), ['Lasagne', 'Spaghetti']);
  choose('#Weeknight');
  assert.deepEqual(chips(), ['#pasta', '#Weeknight']);
  assert.deepEqual(shown(), ['Spaghetti']);
  choose('#pasta');
  assert.deepEqual(chips(), ['#Weeknight']);
  fireEvent.click(screen.getByRole('button', { name: 'Remove #Weeknight filter' }));
  assert.deepEqual(shown().length, RECIPES.length);
  // A tag with a space needs no quotes here.
  choose('#Gluten Free');
  assert.deepEqual(shown(), ['Jalapeño dip']);
});

test('eight tags are offered, a chosen one always, and typing finds the others', () => {
  const tags = [...'abcdefghij'].map((letter) => `tag-${letter}`);
  show([recipe('All', tags)]);
  assert.deepEqual(offered('Tags'), tags.slice(0, 8).map((tag) => `#${tag}`));
  type('tag-j');
  assert.deepEqual(allOffered(), ['#tag-j']);
  choose('#tag-j');
  assert.equal(field().value, '');
  fireEvent.click(field());
  assert.equal(offered('Tags')[0], '#tag-j');
  assert.equal(offered('Tags').length, 8);
});

test('a tag is found with and without its #, and a lone # offers only tags', () => {
  show();
  for (const typed of ['#wee', 'wee']) {
    type(typed);
    assert.deepEqual(allOffered(), ['#Weeknight'], typed);
  }
  type('dip #');
  assert.deepEqual(allOffered(), offered('Tags'));
  assert.equal(allOffered().length, 4);
});

test('Enter makes a filter of a whole #tag, and leaves a plain word a search', () => {
  show();
  type('dip #gluten free');
  key('Enter');
  assert.deepEqual(chips(), ['#Gluten Free']);
  assert.equal(field().value, 'dip ');
  type('pasta');
  key('Enter');
  assert.deepEqual(chips(), ['#Gluten Free']);
  assert.equal(field().value, 'pasta');
  type('quick');
  key('Enter');
  assert.equal(field().value, 'quick');
});

test('"30 min or less" takes prep and cook time together, and leaves out recipes without a time', () => {
  show();
  for (const typed of ['30', 'quick']) {
    type(typed);
    assert.deepEqual(allOffered(), ['30 min or less'], typed);
  }
  choose('30 min or less');
  assert.equal(field().value, '');
  assert.deepEqual(shown(), ['Spaghetti']);
});

test('"easy" finds the easy recipes as it is typed, and can be chosen', () => {
  show();
  type('easy');
  assert.deepEqual(shown(), ['Jalapeño dip']);
  key('Enter');
  assert.deepEqual(chips(), ['Easy']);
  assert.deepEqual(shown(), ['Jalapeño dip']);
});

for (const action of ['Clear', 'Sign out', 'Save']) {
  test(`${action} takes the tags and quick filters away too`, () => {
    show();
    choose('#pasta');
    choose('30 min or less');
    choose('Easy');
    assert.deepEqual(shown(), []);
    fireEvent.click(screen.getByRole('button', { name: action }));
    assert.deepEqual(chips(), []);
    assert.equal(shown().length, RECIPES.length);
  });
}

test('the counts tell how many recipes were found while there is a search or a filter', () => {
  show();
  assert.equal(counts(), '3 saved recipes · 0 favorites');
  type('las');
  assert.equal(counts(), '1 of 3 recipes');
  type(' ');
  assert.equal(counts(), '3 saved recipes · 0 favorites');
  choose('#pasta');
  assert.equal(counts(), '2 of 3 recipes');
});

test('the number found is announced once typing has paused, not at every key', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  show();
  const announced = () => screen.getByRole('status').textContent;
  type('l');
  act(() => mock.timers.tick(900));
  type('las');
  act(() => mock.timers.tick(900));
  assert.equal(announced(), '');
  act(() => mock.timers.tick(100));
  assert.equal(announced(), '1 of 3 recipes');
  // The old number does not come back with the next search.
  type('');
  act(() => mock.timers.tick(1));
  assert.equal(announced(), '');
  type('pasta');
  assert.equal(announced(), '');
  act(() => mock.timers.tick(1000));
  assert.equal(announced(), '2 of 3 recipes');
});

test('accents do not matter, in the search or in the recipe', () => {
  show();
  for (const typed of ['jalapeno', 'JALAPEÑO', 'spághetti']) {
    type(typed);
    assert.equal(shown().length, 1, typed);
    assert.equal(counts(), '1 of 3 recipes', typed);
  }
});

test('a search that finds nothing forgives one letter: missing, wrong or too many', () => {
  show();
  for (const typed of ['spagetti', 'spaghatti', 'spaghettti', 'spaget', 'spagetti #pasta']) {
    type(typed);
    assert.deepEqual(shown(), ['Spaghetti'], typed);
    assert.equal(counts(), '1 close match', typed);
  }
});

test('nothing is forgiven when it need not be, or would find anything', () => {
  show([...RECIPES, recipe('Spagetti pie')]);
  // Found as it is typed, so the other spelling is not shown beside it.
  type('spagetti');
  assert.deepEqual(shown(), ['Spagetti pie']);
  // Two letters off, a wrong first letter, a short word, a number, and a tag, which is exact.
  for (const typed of ['spagati', 'xpaghetti', 'pite', '12345', '#pastaa']) {
    type(typed);
    assert.deepEqual(shown(), [], typed);
    assert.equal(counts(), '0 of 4 recipes', typed);
  }
});

test('only what is not typed yet of a choice is bold', () => {
  show();
  const bold = () => [...panel().querySelectorAll('b')].map((b) => b.textContent);
  assert.deepEqual(bold(), []);
  type('din');
  assert.deepEqual(bold(), ['ner']);
  type('wee');
  assert.deepEqual(bold(), ['knight']);
  assert.ok(within(panel()).getByRole('button', { name: '#Weeknight' }), 'and it is still one name');
  type('christm');
  assert.deepEqual(bold(), ['as']);
});

test('the arrow keys go into the panel, through it and back to the box', () => {
  show();
  key('Escape');
  assert.equal(screen.queryByRole('group', { name: 'Filter recipes' }) === null, true);
  const at = () => document.activeElement.textContent;
  for (const [pressed, name] of [
    ['ArrowDown', 'Breakfast'],
    ['ArrowRight', 'Lunch'],
    ['ArrowLeft', 'Breakfast'],
    ['ArrowLeft', 'Breakfast'],
    ['ArrowDown', 'Favorites'],
    ['ArrowDown', '#pasta'],
    ['ArrowDown', 'Christmas'],
    ['ArrowDown', 'Christmas'],
    ['ArrowRight', 'Christmas'],
    ['ArrowUp', '#pasta'],
    ['ArrowUp', 'Favorites'],
    ['ArrowUp', 'Breakfast'],
  ]) {
    key(pressed);
    assert.equal(at(), name, pressed);
  }
  key('ArrowUp');
  assert.equal(document.activeElement === field(), true);
  key('ArrowDown');
  key('Escape');
  assert.equal(document.activeElement === field(), true);
});

test('an arrow with another key is left to the browser: Alt and left goes back a page', () => {
  show();
  for (const place of [field(), within(panel()).getByRole('button', { name: 'Lunch' })]) {
    act(() => place.focus());
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      for (const pressed of ['ArrowLeft', 'ArrowDown']) {
        assert.equal(fireEvent.keyDown(place, { key: pressed, [modifier]: true }), true, `${modifier} ${pressed}`);
        assert.equal(document.activeElement === place, true, `${modifier} ${pressed}`);
      }
    }
  }
});

test('a tag as long as they may be is found up to its last letter, and one with two # can be chosen', () => {
  const long = 'x'.repeat(24) + ' ' + 'y'.repeat(25);
  show([recipe('Long', [long]), recipe('Hashes', ['##odd'])]);
  assert.equal(long.length, 50);
  type(`#${long.slice(0, 49)}`);
  assert.deepEqual(allOffered(), [`#${long}`]);
  type(`#${long} `);
  key('Enter');
  assert.deepEqual(chips(), [`#${long}`]);
  assert.equal(field().value, '');
  assert.deepEqual(shown(), ['Long']);
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  choose('##odd');
  assert.deepEqual(shown(), ['Hashes']);
  choose('##odd');
  assert.deepEqual(chips(), []);
});

test('hostile text in a tag or the search is only text', () => {
  const tag = '<img src=x onerror=alert(1)> "(.*)+$';
  show([recipe('Odd', [tag])]);
  assert.deepEqual(offered('Tags'), [`#${tag}`]);
  assert.equal(panel().querySelector('img') === null, true);
  choose(`#${tag}`);
  assert.deepEqual(shown(), ['Odd']);
  type('(.*)+$[');
  assert.deepEqual(shown(), []);
});
