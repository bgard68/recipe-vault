// The recipe page's toolbar, grid and cards, and the recipe window's footer: where focus goes, what
// they say, and the sizes the stylesheet gives them. Layout itself needs a browser: the DOM here has
// none, so those tests read the declarations.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { RecipeDetailFooter } from '../src/components/RecipeDetailFooter.tsx';
import { RecipeGrid } from '../src/components/RecipeGrid.tsx';
import { RecipeToolbar } from '../src/components/RecipeToolbar.tsx';
import { readRules, styleOf } from './support/stylesheet.mjs';

afterEach(cleanup);

const ignore = () => {};
const button = (name) => screen.getByRole('button', { name });
const has = (name) => screen.queryByRole('button', { name }) !== null;
/** As a browser does it: the pressed button has focus. */
function press(element) {
  element.focus();
  fireEvent.click(element);
}
// Booleans, not elements: a failing assert on a DOM node inspects its whole graph.
const focusIsOn = (element) => document.activeElement === element;

const styles = readRules('styles.css');
const PHONE = '@media (max-width: 720px)';
const px = (value) => Number(value.match(/^([\d.]+)px$/)[1]);

const RECIPE = { id: 'r1', title: 'Soup', servings: 2 };
const showFooter = (props = {}) =>
  render(h(RecipeDetailFooter, { recipe: RECIPE, onEdit: ignore, onDelete: async () => {}, ...props }));

test('Delete Recipe puts focus on the question, and Cancel puts it back on the button', () => {
  showFooter();
  assert.ok(focusIsOn(document.body), 'opening the window does not move focus here');
  press(button('Delete Recipe'));
  // The whole group, so that the question is announced and a held Enter key presses nothing.
  const question = screen.getByRole('group', { name: 'Delete “Soup”?' });
  assert.ok(focusIsOn(question));
  assert.equal(question.getAttribute('tabindex'), '-1', 'without it a browser would not focus it');
  press(button('Cancel'));
  assert.ok(focusIsOn(button('Delete Recipe')));
});

test('the delete question has the footer to itself', () => {
  showFooter();
  assert.ok(has('Edit Recipe'));
  press(button('Delete Recipe'));
  assert.ok(!has('Edit Recipe'));
  press(button('Cancel'));
  assert.ok(has('Edit Recipe'));
});

test('focus is on the question while a delete runs, and still there when it failed', async () => {
  let finish;
  showFooter({ onDelete: () => new Promise((resolve) => (finish = resolve)) });
  press(button('Delete Recipe'));
  press(button('Confirm Delete'));
  // The DOM here leaves focus on a button that gets disabled; a browser takes it away.
  assert.ok(button('Deleting...').disabled);
  const question = () => screen.getByRole('group', { name: 'Delete “Soup”?' });
  assert.ok(focusIsOn(question()));
  // A failure is reported by the caller, which leaves the recipe open.
  await act(async () => finish());
  assert.ok(!button('Confirm Delete').disabled);
  assert.ok(focusIsOn(question()));
});

function Toolbar(props) {
  const [search, setSearch] = useState('soup');
  return h(RecipeToolbar, {
    displayName: 'Alex',
    recipeCount: 0,
    favoriteCount: 0,
    search,
    onSearchChange: setSearch,
    category: 'All',
    onCategoryChange: ignore,
    favoritesOnly: false,
    onToggleFavoritesOnly: ignore,
    sortBy: 'updated',
    onSortChange: ignore,
    ...props,
  });
}

test('Clear search empties the box and leaves focus in it', () => {
  render(h(Toolbar));
  press(button('Clear search'));
  const box = screen.getByRole('searchbox', { name: 'Search recipes' });
  assert.equal(box.value, '');
  assert.ok(focusIsOn(box));
});

test('the counts are given only once they are known', () => {
  const line = (props) => {
    cleanup();
    render(h(Toolbar, props));
    return document.querySelector('.hero-subtitle').textContent;
  };
  assert.equal(line({ countsKnown: false }), "Your recipes haven't loaded yet");
  assert.equal(line({}), '0 saved recipes · 0 favorites');
  assert.equal(line({ recipeCount: 1, favoriteCount: 1, countsKnown: true }), '1 saved recipe · 1 favorite');
});

const GRID = {
  loading: false,
  loadError: null,
  recipes: [],
  totalCount: 0,
  writesInFlight: false,
  onRetry: ignore,
  onAddFirst: ignore,
  onClearFilters: ignore,
  onOpen: ignore,
  onToggleFavorite: ignore,
};
const CARD = { ...RECIPE, category: 'Dinner', difficulty: 'Easy', prepTime: 5, cookTime: 5, rating: 0, tags: [] };

test('Clear Filters gives focus to the recipes that take its place; recipes coming in later do not', () => {
  function Filtered() {
    const [recipes, setRecipes] = useState([]);
    return h('div', null, [
      h(RecipeGrid, { ...GRID, key: 'grid', recipes, totalCount: 1, onClearFilters: () => setRecipes([CARD]) }),
      h('button', { key: 'later', onClick: () => setRecipes([{ ...CARD }]) }, 'Later'),
    ]);
  }
  render(h(Filtered));
  press(button('Clear Filters'));
  const list = screen.getByRole('region', { name: 'Recipes' });
  assert.ok(focusIsOn(list));
  assert.equal(list.getAttribute('tabindex'), '-1', 'without it a browser would not focus it');
  press(button('Later'));
  assert.ok(focusIsOn(button('Later')));
});

test('an empty collection says how to fill it, and a search without a match does not', () => {
  const text = (totalCount) => {
    cleanup();
    render(h(RecipeGrid, { ...GRID, totalCount }));
    return document.querySelector('.empty-state').textContent;
  };
  for (const way of [/Type in your first recipe/, /paste one/, /import a backup/, /restore the sample recipes/]) {
    assert.match(text(0), way);
  }
  assert.doesNotMatch(text(3), /notebook is empty/);
});

test('nothing stretches a card description past its two lines', () => {
  const description = styleOf(styles, '.recipe-card-desc');
  assert.equal(description['-webkit-line-clamp'], '2');
  assert.ok(!('flex' in description) && !('flex-grow' in description));
  assert.equal(styleOf(styles, '.recipe-meta-row')['margin-top'], 'auto', 'which keeps the times at the bottom');
});

test('a rating star is at least 24px on a computer and 44px on a phone', () => {
  for (const side of ['width', 'height']) {
    assert.ok(px(styleOf(styles, '.star-btn')[side]) >= 24);
    assert.ok(px(styleOf(styles, '.star-btn', PHONE)[side]) >= 44);
  }
});

test('the toast fits in the room every window leaves free under it: one line, or three on a phone', () => {
  const room = 'var(--toast-room)';
  assert.ok(styleOf(styles, '.modal-backdrop').padding.endsWith(room));
  assert.ok(styleOf(styles, '.modal-backdrop', PHONE).padding.endsWith(room));
  assert.match(styleOf(styles, '.modal-panel')['max-height'], /100%/, 'a window stays inside that padding');

  const base = styleOf(styles, '.toast');
  const phone = { 'line-height': '1.5', ...base, ...styleOf(styles, '.toast', PHONE) };
  const height = (toast, lines) =>
    px(toast.bottom) +
    2 * px(toast.padding.split(' ')[0]) +
    lines * parseFloat(toast['font-size']) * 16 * Number(toast['line-height']);
  const wideRoom = px(styleOf(styles, ':root')['--toast-room']);
  const phoneRoom = px(styleOf(styles, ':root', '@media (max-width: 720px) and (min-height: 481px)')['--toast-room']);
  assert.ok(height({ 'line-height': '1.5', ...base }, 1) <= wideRoom);
  assert.ok(height(phone, 3) <= phoneRoom);
  assert.ok(height(phone, 1) <= wideRoom, 'and one line on a phone on its side');
});
