// Pressing a tag of the open recipe shows the recipes with it: the filter hook, the tags in the recipe
// window and on the cards, and the real App in local-preview mode against a scripted API.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';
import { useRecipeFilters } from '../src/hooks/useRecipeFilters.ts';
import { dayOf } from '../src/utils/calendarDays.ts';
import { holidayOf } from '../src/utils/holidays.ts';
import { keepPageAtTop } from '../src/utils/keepPageAtTop.ts';
import { readRules, styleOf } from './support/stylesheet.mjs';

const HOSTILE = '<img src=x onerror=alert(1)>';

const recipe = (id, title, tags, overrides = {}) => ({
  id,
  userId: 'local-preview',
  title,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags,
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});
const RECIPES = [
  recipe('r1', 'Soup', ['vegan', 'Christmas', HOSTILE], { favorite: true }),
  recipe('r2', 'Bread', ['#Vegan']),
  recipe('r3', 'Ham', ['christmas', 'Pork']),
];

const noop = () => {};
const originalFetch = globalThis.fetch;
const originalScrollTo = window.scrollTo;
let restores = [];
let scrolls;

beforeEach(() => {
  scrolls = [];
  window.scrollTo = (...to) => scrolls.push(to);
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  restores = [];
  globalThis.fetch = originalFetch;
  window.scrollTo = originalScrollTo;
  sessionStorage.clear();
});

// The filters

const useFilters = () => renderHook(() => useRecipeFilters(RECIPES)).result;
const show = (filters, tag) => {
  let name;
  act(() => (name = filters.current.showTag(tag)));
  return name;
};
const shownBy = (filters) => filters.current.filteredRecipes.map((r) => r.id).sort();

test('a tag becomes the only filter: the search and the others are cleared, the sort order stays', () => {
  const filters = useFilters();
  act(() => {
    filters.current.setSearch('ham');
    filters.current.setCategory('Baking');
    filters.current.setHoliday(holidayOf('easter'));
    filters.current.toggleTag('Pork');
    filters.current.toggleFavoritesOnly();
    filters.current.toggleQuickOnly();
    filters.current.toggleEasyOnly();
    filters.current.setSortBy('title');
  });
  assert.equal(show(filters, 'vegan'), 'vegan');
  const { search, category, holiday, chosenTags, favoritesOnly, quickOnly, easyOnly, sortBy } = filters.current;
  assert.deepEqual(
    { search, category, holiday, chosenTags, favoritesOnly, quickOnly, easyOnly, sortBy },
    {
      search: '',
      category: 'All',
      holiday: undefined,
      chosenTags: ['vegan'],
      favoritesOnly: false,
      quickOnly: false,
      easyOnly: false,
      sortBy: 'title',
    }
  );
  assert.deepEqual(shownBy(filters), ['r1', 'r2']);
});

test('a tag is set, not toggled, and is the one in the list of tags however it was saved', () => {
  const filters = useFilters();
  for (const tag of ['vegan', 'vegan', '#Vegan', ' VEGAN ']) {
    assert.equal(show(filters, tag), 'vegan', tag);
    assert.deepEqual(filters.current.chosenTags, ['vegan'], tag);
    assert.ok(filters.current.tags.includes('vegan'));
    assert.deepEqual(shownBy(filters), ['r1', 'r2'], tag);
  }
  show(filters, 'pork');
  assert.deepEqual(filters.current.chosenTags, ['Pork'], 'as the list writes it');
});

test("a holiday's tag sets the holiday, not a tag, and stays set when pressed again", () => {
  const filters = useFilters();
  show(filters, 'vegan');
  for (const tag of ['christmas', '#Christmas']) {
    assert.equal(show(filters, tag), 'Christmas');
    assert.equal(filters.current.holiday, holidayOf('christmas'));
    assert.deepEqual(filters.current.chosenTags, []);
    assert.deepEqual(shownBy(filters), ['r1', 'r3']);
  }
});

// The tags on screen

const windowOf = (tags, props) =>
  render(
    h(RecipeDetailModal, {
      recipe: recipe('r', 'Pie', tags),
      onClose: noop,
      onEdit: noop,
      onDuplicate: noop,
      onDelete: async () => {},
      onToggleFavorite: noop,
      onRate: noop,
      notify: noop,
      ...props,
    })
  );
const chips = () => [...document.querySelectorAll('.tag-chip')].map((chip) => chip.textContent);
const tagButtons = () => [...document.querySelectorAll('.tag-row button')];

test('every tag of the open recipe is a button that says what it does', () => {
  const pressed = [];
  const tags = ['one', 'two', 'three', 'four', 'five', '#vegan', HOSTILE];
  windowOf(tags, { onShowTag: (tag) => pressed.push(tag) });
  assert.deepEqual(chips(), tags.map((tag) => `#${tag}`));
  assert.equal(document.querySelectorAll('img').length, 0, 'the tag is text, not markup');
  for (const name of ['one', 'vegan', HOSTILE]) fireEvent.click(screen.getByRole('button', { name: `Show recipes tagged ${name}` }));
  assert.deepEqual(pressed, ['one', '#vegan', HOSTILE]);
  assert.equal(tagButtons().length, tags.length);
  assert.ok(tagButtons().every((button) => button.type === 'button'));
});

test('without a handler the tags are plain text, and a tag that is only a # always is', () => {
  windowOf(['vegan', 'christmas']);
  assert.deepEqual(chips(), ['#vegan', '#christmas']);
  assert.equal(tagButtons().length, 0);
  cleanup();
  windowOf(['#', 'vegan'], { onShowTag: noop });
  assert.equal(chips().length, 2);
  assert.equal(tagButtons().length, 1);
});

test('a recipe card shows no tags', () => {
  render(h(RecipeCard, { recipe: RECIPES[0], onOpen: noop, onToggleFavorite: noop }));
  assert.ok(screen.getByRole('button', { name: 'Soup' }));
  assert.doesNotMatch(document.body.textContent, /vegan|christmas|#/i);
});

test('a tag is finger-sized on a phone and a tablet', () => {
  const touch = styleOf(readRules('styles.css'), '.tag-button', '@media screen and (max-width: 720px), screen and (pointer: coarse)');
  assert.deepEqual([touch['min-height'], touch['min-width']], ['44px', '44px']);
});

// The page's place

/** The browser goes back to where the page was. Returns whether it was sent to the top again. */
function isHeldAtTop() {
  const originalY = Object.getOwnPropertyDescriptor(window, 'scrollY');
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => 900 });
  const before = scrolls.length;
  try {
    window.dispatchEvent(new Event('scroll'));
  } finally {
    if (originalY) Object.defineProperty(window, 'scrollY', originalY);
    else delete window.scrollY;
  }
  return scrolls.length > before;
}

test('the page is held at its top until the user does anything, the time is up or the hold is ended', () => {
  const originalSetTimeout = window.setTimeout;
  let timeIsUp;
  window.setTimeout = (callback) => {
    timeIsUp = callback;
    return 0;
  };
  try {
    const doEvent = (type) => () => window.dispatchEvent(new Event(type));
    const ends = {
      wheel: doEvent('wheel'),
      touch: doEvent('touchstart'),
      press: doEvent('pointerdown'),
      key: doEvent('keydown'),
      time: () => timeIsUp(),
      caller: (stop) => stop(),
    };
    for (const [name, end] of Object.entries(ends)) {
      const stop = keepPageAtTop();
      assert.ok(isHeldAtTop(), name);
      end(stop);
      assert.ok(!isHeldAtTop(), name);
    }
  } finally {
    window.setTimeout = originalSetTimeout;
  }
});

// The app

const json = (body, headers = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } });

async function openApp() {
  globalThis.fetch = async () => json({ storage: 'cosmos' });
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  const entries = [{ id: 'm1', date: dayOf(new Date()), recipeId: 'r1', title: 'Soup', servings: 2 }];
  const deps = {
    getToken: async () => null,
    retry: {
      fetch: async (url) => {
        const { pathname } = new URL(url, 'http://localhost');
        if (pathname === '/api/meal-plan') return json({ entries }, { ETag: '"none"' });
        return json({ storage: 'cosmos', recipes: RECIPES, etags: {}, continuationToken: null });
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  };
  restores = [replaceApiDependenciesForTests(deps), replaceKitchenDependenciesForTests(deps)];
  render(h(App));
  await screen.findByRole('button', { name: 'Soup' });
}
const button = (name) => screen.getByRole('button', { name });
/** As a user does: a click focuses the button. */
const press = (element) => {
  element.focus();
  fireEvent.click(element);
};
const viewButton = (name) => [...document.querySelectorAll('nav[aria-label="Views"] button')].find((b) => b.textContent === name);
const currentView = () => document.querySelector('nav[aria-label="Views"] [aria-current="page"]').textContent;
const cards = () => [...document.querySelectorAll('.recipe-card-title')].map((title) => title.textContent).sort();
const chosen = () => [...document.querySelectorAll('.search-chip')].map((chip) => chip.textContent);
const dialogCount = () => document.querySelectorAll('[role="dialog"]').length;
const flush = () => act(async () => {});

function assertAtTheRecipes(toast) {
  assert.equal(dialogCount(), 0, 'the recipe is closed');
  assert.equal(currentView(), 'Recipes');
  assert.ok(document.activeElement === document.querySelector('main'), 'focus is on the main area');
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Recipes');
  assert.deepEqual(scrolls.at(-1), [0, 0]);
  assert.equal(document.querySelector('.toast[role="status"]').textContent, toast);
}

test('a tag pressed in a recipe closes it and shows only the recipes with that tag', async () => {
  await openApp();
  const search = () => screen.getByRole('searchbox', { name: 'Search recipes' });
  fireEvent.click(search());
  fireEvent.click(button('Favorites'));
  fireEvent.change(search(), { target: { value: 'soup' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort recipes' }), { target: { value: 'title' } });
  assert.deepEqual(cards(), ['Soup']);
  press(button('Soup'));
  press(button('Show recipes tagged vegan'));
  // At once: the page is held for a second only.
  assert.ok(isHeldAtTop(), 'the browser goes back to its old place after the window closed');
  assert.deepEqual(cards(), ['Bread', 'Soup']);
  assert.deepEqual(chosen(), ['#vegan']);
  assert.equal(search().value, '');
  assert.equal(screen.getByRole('combobox', { name: 'Sort recipes' }).value, 'title');
  assertAtTheRecipes('Showing recipes tagged "vegan".');

  // Again, now that it is the filter, from the tag saved with a '#'.
  press(button('Bread'));
  press(button('Show recipes tagged Vegan'));
  assert.deepEqual(cards(), ['Bread', 'Soup']);
  assert.deepEqual(chosen(), ['#vegan']);
  assertAtTheRecipes('Showing recipes tagged "vegan".');
});

test('a holiday pressed in a recipe chooses the holiday', async () => {
  await openApp();
  press(button('Ham'));
  press(button('Show recipes tagged christmas'));
  assert.deepEqual(cards(), ['Ham', 'Soup']);
  assert.deepEqual(chosen(), ['Christmas']);
  assertAtTheRecipes('Showing recipes tagged "Christmas".');
});

test('from the meal plan a tag goes to the recipes, and Back has no step left to spend', async () => {
  await openApp();
  fireEvent.click(viewButton('Meal plan'));
  press(await screen.findByRole('button', { name: 'Soup' }));
  await flush();
  assert.equal(window.history.state.backSteps, 2, 'the plan and the window');
  press(button('Show recipes tagged vegan'));
  assert.deepEqual(cards(), ['Bread', 'Soup']);
  assertAtTheRecipes('Showing recipes tagged "vegan".');
  await waitFor(() => assert.equal(window.history.state.backSteps, 0));
  assertAtTheRecipes('Showing recipes tagged "vegan".');
});

test("the form's tag bar offers the tags of the user's own recipes", async () => {
  await openApp();
  press(button('New Recipe'));
  const field = screen.getByRole('textbox', { name: 'Tags' });
  field.focus();
  fireEvent.change(field, { target: { value: 'po' } });
  press(button('#Pork'));
  assert.ok(button('Remove pork'));
});