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

test('a "#tag" search keeps only recipes with that tag', () => {
  // Owner decision 2026-12-21: "#word filters by tag" - #vegan shows only recipes tagged vegan.
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#vegan' })), ['curry']);
  const hashTagged = recipe({ id: 'hash', tags: ['#vegan'] });
  assert.deepEqual(ids(filterAndSortRecipes([hashTagged], { ...ALL, search: '#vegan' })), ['hash']);
});

test('a "#tag" search is case-insensitive and ignores surrounding spaces', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '  #VEGAN  ' })), ['curry']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#sweet' })), ['pancakes']);
});

test('a "#tag" search matches the whole tag, not a prefix or a substring', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#veg' })), []);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#ki' })), []);
});

test('a "#tag" search does not match the title, description or ingredients', () => {
  // "curry", "crunchy" and "apple" all appear in recipes, but never as a tag.
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#curry' })), []);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#crunchy' })), []);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#apple' })), []);
});

test('several "#tags" must all be on the recipe', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#sweet #kids' })), ['pancakes']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#sweet #vegan' })), []);
});

test('"#tag" plus text needs both the tag and the text', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#vegan chickpea' })), ['curry']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: 'chickpea #vegan' })), ['curry']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#vegan apple' })), []);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#quick chickpea' })), []);
});

test('the text left beside a "#tag" is matched word by word', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#vegan chickpea curry' })), ['curry']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#vegan curry chickpea' })), ['curry']);
});

test('every word must match, in any order and each in any searched field', () => {
  const roast = recipe({
    id: 'roast',
    title: 'Sunday Roast',
    description: 'Crispy skin',
    tags: ['family'],
    ingredients: [{ item: 'Chicken thighs' }, { item: 'garlic cloves' }],
  });
  const list = [roast, ...recipes];
  const found = (search) => ids(filterAndSortRecipes(list, { ...ALL, search }));
  assert.deepEqual(found('chicken garlic'), ['roast'], 'two ingredients');
  assert.deepEqual(found('GARLIC  sunday\tcrispy family'), ['roast'], 'title, description, tag and ingredient');
  assert.deepEqual(found('chick'), ['curry', 'roast'], 'part of a word');
  assert.deepEqual(found('chick garl'), ['roast'], 'parts of words');
  assert.deepEqual(found('chicken coconut'), [], 'each word is in some recipe, but not in one');
  assert.deepEqual(found('garlic #family chicken'), ['roast'], 'words on both sides of a tag');
});

test('a word or "#tag" that is repeated is looked up once', () => {
  // Stand-ins that count the look-ups and always match, so that nothing ends the search early.
  let lookUps = 0;
  const always = { includes: () => ++lookUps > 0 };
  const byWord = recipe({ id: 'word', title: { toLowerCase: () => always } });
  assert.deepEqual(ids(filterAndSortRecipes([byWord], { ...ALL, search: 'Egg egg '.repeat(1000) })), ['word']);
  assert.equal(lookUps, 1);
  lookUps = 0;
  const byTag = recipe({ id: 'tag', tags: { map: () => always } });
  assert.deepEqual(ids(filterAndSortRecipes([byTag], { ...ALL, search: '#Egg #egg '.repeat(1000) })), ['tag']);
  assert.equal(lookUps, 1);
});

test('a word does not match across the end of one field and the start of the next', () => {
  const split = recipe({ id: 'split', title: 'Lemon', description: 'ade', tags: ['ab', 'cd'], ingredients: [{ item: 'ef' }] });
  assert.deepEqual(filterAndSortRecipes([split], { ...ALL, search: 'lemonade' }), []);
  assert.deepEqual(filterAndSortRecipes([split], { ...ALL, search: 'abcd' }), []);
});

test('a bare "#" names no tag and is ignored', () => {
  assert.equal(filterAndSortRecipes(recipes, { ...ALL, search: '#' }).length, 3);
  assert.equal(filterAndSortRecipes(recipes, { ...ALL, search: '#   ' }).length, 3);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '# curry' })), ['curry']);
});

test('a "#" inside a word is plain text, not a tag', () => {
  const sharp = recipe({ id: 'sharp', title: 'C#minor cake' });
  assert.deepEqual(ids(filterAndSortRecipes([sharp, curry], { ...ALL, search: 'c#minor' })), ['sharp']);
});

test('a "#tag" search combines with category and favorites', () => {
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#kids', favoritesOnly: true })), ['pancakes']);
  assert.deepEqual(ids(filterAndSortRecipes(recipes, { ...ALL, search: '#kids', category: 'Dinner' })), []);
});

// A tag with spaces is quoted right after the '#': #"gluten free".
const glutenFree = recipe({ id: 'gf', title: 'Rice Bowl', tags: ['Gluten Free', 'quick'] });
const glutenFreeish = recipe({ id: 'gfx', title: 'Rice Cakes', tags: ['gluten free-ish'] });
const plainGluten = recipe({ id: 'g', title: 'Bread', tags: ['gluten', 'free'] });
const spaced = [glutenFree, glutenFreeish, plainGluten];

test('a quoted "#tag" matches a tag with spaces, case-insensitively', () => {
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten free"' })), ['gf']);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"GLUTEN FREE"' })), ['gf']);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '  #" gluten free "  ' })), ['gf']);
});

test('a quoted "#tag" matches the whole tag, not a prefix, and not the words as separate tags', () => {
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten"' })), ['g']);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten fr"' })), []);
  // Without the quotes it stays two things: the tag "gluten" and the free text "free".
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#gluten free' })), ['g']);
});

test('a quoted "#tag" combines with plain "#tags" and free text', () => {
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten free" #quick' })), ['gf']);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: 'rice #"gluten free"' })), ['gf']);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten free" bread' })), []);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten free" #"quick"' })), ['gf']);
});

test('an unclosed quote takes the rest of the search as the tag', () => {
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten free' })), ['gf']);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: 'rice #"gluten free' })), ['gf']);
  // The rest really is all tag: "free rice" is not split off as text.
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"gluten free rice' })), []);
});

test('an empty quoted "#tag" names no tag and is ignored', () => {
  assert.equal(filterAndSortRecipes(spaced, { ...ALL, search: '#""' }).length, 3);
  assert.equal(filterAndSortRecipes(spaced, { ...ALL, search: '#"   "' }).length, 3);
  assert.equal(filterAndSortRecipes(spaced, { ...ALL, search: '#"' }).length, 3);
  assert.deepEqual(ids(filterAndSortRecipes(spaced, { ...ALL, search: '#"" bread' })), ['g']);
});

test('a quote that does not follow the "#" straight away is plain text', () => {
  // '"rice' starts no tag; and a '"' inside a plain #tag is part of that tag.
  const quoted = recipe({ id: 'q', title: 'Say "rice" twice', tags: ['a"b'] });
  assert.deepEqual(ids(filterAndSortRecipes([quoted, glutenFree], { ...ALL, search: '"rice"' })), ['q']);
  assert.deepEqual(ids(filterAndSortRecipes([quoted, glutenFree], { ...ALL, search: '#a"b' })), ['q']);
  const sharp = recipe({ id: 'sharp', title: 'C#"minor" cake' });
  assert.deepEqual(ids(filterAndSortRecipes([sharp, curry], { ...ALL, search: 'c#"minor"' })), ['sharp']);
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
