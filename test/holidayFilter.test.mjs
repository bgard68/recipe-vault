// The Holiday filter: which recipes it keeps, which holidays it offers, and that a chosen one can
// always be undone. The real filter hook and toolbar, wired as App.tsx wires them.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeToolbar } from '../src/components/RecipeToolbar.tsx';
import { useRecipeFilters } from '../src/hooks/useRecipeFilters.ts';
import { readRules, styleOf } from './support/stylesheet.mjs';

afterEach(cleanup);

const recipe = (title, tags, category = 'Dinner') => ({
  id: title,
  title,
  description: '',
  category,
  favorite: false,
  rating: 0,
  prepTime: 0,
  cookTime: 0,
  tags,
  ingredients: [],
  updatedAt: '2026-01-01T00:00:00Z',
});

function Recipes({ recipes }) {
  const filters = useRecipeFilters(recipes);
  return h('div', null, [
    h(RecipeToolbar, {
      key: 'toolbar',
      displayName: 'Alex',
      recipeCount: recipes.length,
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
    h('button', { key: 'clear', onClick: filters.clearFilters }, 'Clear'),
    h('button', { key: 'reset', onClick: filters.resetFilters }, 'Reset'),
  ]);
}
const show = (...recipes) => {
  const { rerender } = render(h(Recipes, { recipes }));
  return (...changed) => rerender(h(Recipes, { recipes: changed }));
};

const dropDown = (name) => screen.queryByRole('combobox', { name });
const hasHolidays = () => dropDown('Holiday') !== null;
const choices = () => [...dropDown('Holiday').options].map((option) => option.textContent);
const chosen = () => dropDown('Holiday').selectedOptions[0].textContent;
/** By its text, as the user does. */
function choose(name, text) {
  const option = [...dropDown(name).options].find((o) => o.textContent === text);
  fireEvent.change(dropDown(name), { target: { value: option.value } });
}
const shown = () => screen.queryAllByRole('listitem').map((item) => item.textContent).sort();

test('a holiday keeps the recipes tagged with it, however the tag was typed', () => {
  show(
    recipe('Cake', ["new year's"]),
    recipe('Dip', ['quick', 'New Years']),
    recipe('Goose', ['#Christmas']),
    recipe('Jam', ['christmassy']),
    recipe('Soup', [])
  );
  choose('Holiday', "New Year's");
  assert.deepEqual(shown(), ['Cake', 'Dip']);
  choose('Holiday', 'Christmas');
  assert.deepEqual(shown(), ['Goose']);
  choose('Holiday', 'All holidays');
  assert.deepEqual(shown(), ['Cake', 'Dip', 'Goose', 'Jam', 'Soup']);
});

test('only the holidays of the recipes are offered, also of those another filter hides', () => {
  show(recipe('Goose', ['#Christmas']), recipe('Lamb', ['easter', 'Christmas']), recipe('Eggs', ['Passover'], 'Breakfast'));
  const all = ['All holidays', 'Passover', 'Easter', 'Christmas'];
  assert.deepEqual(choices(), all);
  choose('Recipe type', 'Breakfast');
  assert.deepEqual(shown(), ['Eggs']);
  assert.deepEqual(choices(), all);
  choose('Holiday', 'Passover');
  assert.deepEqual(choices(), all);
});

test('without a holiday recipe there is no Holiday drop-down', () => {
  const change = show(recipe('Soup', ['quick']));
  assert.ok(!hasHolidays());
  change(recipe('Soup', ['quick', 'halloween']));
  assert.ok(hasHolidays());
});

for (const [how, left] of Object.entries({
  deleted: [recipe('Soup', [])],
  untagged: [recipe('Soup', []), recipe('Lamb', [])],
})) {
  test(`a chosen holiday can be undone after its last recipe was ${how}`, () => {
    const change = show(recipe('Soup', []), recipe('Lamb', ['easter']));
    choose('Holiday', 'Easter');
    change(...left);
    assert.deepEqual(shown(), []);
    assert.equal(chosen(), 'Easter');
    choose('Holiday', 'All holidays');
    assert.deepEqual(shown(), left.map(({ title }) => title).sort());
    assert.ok(!hasHolidays(), 'nothing is left to choose');
  });
}

for (const action of ['Clear', 'Reset']) {
  test(`${action} sets the holiday back to all`, () => {
    show(recipe('Soup', []), recipe('Lamb', ['easter']));
    choose('Holiday', 'Easter');
    assert.deepEqual(shown(), ['Lamb']);
    fireEvent.click(screen.getByRole('button', { name: action }));
    assert.equal(chosen(), 'All holidays');
    assert.deepEqual(shown(), ['Lamb', 'Soup']);
  });
}

test('a chosen type or holiday looks different from "All"', () => {
  show(recipe('Lamb', ['easter']));
  const highlighted = () => ['Recipe type', 'Holiday'].filter((name) => dropDown(name).matches('.filter-select.is-active'));
  assert.deepEqual(highlighted(), []);
  choose('Recipe type', 'Dinner');
  assert.deepEqual(highlighted(), ['Recipe type']);
  choose('Holiday', 'Easter');
  assert.deepEqual(highlighted(), ['Recipe type', 'Holiday']);

  const plain = styleOf(readRules('styles.css'), '.sort-select');
  const active = styleOf(readRules('filterBar.css'), '.filter-select.is-active');
  assert.notEqual(active.background, plain.background);
});
