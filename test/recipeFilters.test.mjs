import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countFavorites, filterAndSortRecipes } from '../src/utils/recipeFilters.ts';

function recipe(overrides) {
  return {
    id: overrides.id,
    title: 'Untitled',
    description: '',
    category: 'Dinner',
    favorite: false,
    rating: 0,
    prepTime: 0,
    cookTime: 0,
    tags: [],
    ingredients: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const ALL = { search: '', category: 'All', favoritesOnly: false, sortBy: 'updated' };

const pancakes = recipe({
  id: 'pancakes',
  title: 'Fluffy Pancakes',
  description: 'Weekend breakfast',
  category: 'Breakfast',
  favorite: true,
  rating: 5,
  prepTime: 10,
  cookTime: 15,
  tags: ['Sweet', 'kids'],
  ingredients: [{ item: 'Buttermilk' }, { item: 'flour' }],
  updatedAt: '2026-03-01T00:00:00.000Z',
});
const curry = recipe({
  id: 'curry',
  title: 'Chickpea Curry',
  description: 'Spicy and warming',
  category: 'Dinner',
  favorite: false,
  rating: 4,
  prepTime: 15,
  cookTime: 30,
  tags: ['vegan'],
  ingredients: [{ item: 'Chickpeas' }, { item: 'Coconut milk' }],
  updatedAt: '2026-04-01T00:00:00.000Z',
});
const salad = recipe({
  id: 'salad',
  title: 'Apple Salad',
  description: 'Crunchy lunch',
  category: 'Lunch',
  favorite: true,
  rating: 4,
  prepTime: 5,
  cookTime: 0,
  tags: ['quick'],
  ingredients: [{ item: 'Apple' }],
  updatedAt: '2026-02-01T00:00:00.000Z',
});
const recipes = [pancakes, curry, salad];

const ids = (list) => list.map((r) => r.id);

test('no filters returns every recipe, newest update first', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, ALL)), ['curry', 'pancakes', 'salad']);
});

test('search matches the title, case-insensitively and ignoring surrounding spaces', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '  CURRY ' })), ['curry']);
});

test('search matches the description', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: 'crunchy' })), ['salad']);
});

test('search matches ingredient names', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: 'buttermilk' })), ['pancakes']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: 'milk' })), ['curry', 'pancakes']);
});

test('search matches tags, case-insensitively', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: 'sweet' })), ['pancakes']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: 'VEGAN' })), ['curry']);
});

test('a "#tag" search is matched literally, "#" included, as today', () => {
  // The placeholder suggests "#tags", but the filter does not strip the "#": a search for
  // "#vegan" only matches text that contains "#vegan".
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#vegan' })), []);
  const hashTagged = recipe({ id: 'hash', tags: ['#vegan'] });
  assert.deepEqual(ids(filterAndSortRecipes([hashTagged], { ...ALL, search: '#vegan' })), ['hash']);
});

test('a search that matches nothing returns an empty list', () => {
  assert.deepEqual(filterAndSortRecipes(recipes, { ...ALL, search: 'zzz' }), []);
});

test('a blank search does not filter', () => {
  assert.equal(filterAndSortRecipes(recipes, { ...ALL, search: '   ' }).length, 3);
});

test('category keeps only that category', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, category: 'Lunch' })), ['salad']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, category: 'Dessert' })), []);
});

test('favorites only keeps favorites', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, favoritesOnly: true })), ['pancakes', 'salad']);
});

test('filters combine', () => {
  const filters = { ...ALL, category: 'Breakfast', favoritesOnly: true, search: 'flour' };
  assert.deepEqual(ids(filterAndSortRecipes(recipes, filters)), ['pancakes']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...filters, search: 'apple' })), []);
});

test('sort by title is alphabetical', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, sortBy: 'title' })), ['salad', 'curry', 'pancakes']);
});

test('sort by quickest uses prep plus cook time, shortest first', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, sortBy: 'quickest' })), ['salad', 'pancakes', 'curry']);
});

test('sort by rating is highest first, ties broken by the newest update', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, sortBy: 'rating' })), ['pancakes', 'curry', 'salad']);
});

test('sort by updated is newest first', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, sortBy: 'updated' })), ['curry', 'pancakes', 'salad']);
});

test('an unknown sort falls back to newest update first', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, sortBy: 'bogus' })), ['curry', 'pancakes', 'salad']);
});

test('the input list is not modified', () => {
  const input = [...recipes];
  filterAndSortRecipes(input, { ...ALL, sortBy: 'title' });
  assert.deepEqual(ids(input), ['pancakes', 'curry', 'salad']);
});

test('countFavorites counts every favorite, ignoring filters', () => {
  assert.equal(countFavorites(recipes), 2);
  assert.equal(countFavorites([]), 0);
});
