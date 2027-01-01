// The question about recipes copied before, which have the same name as one of the app's: what it says, whom
// it asks about, and that linking sends nothing out.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { SameNamesNotice } from '../src/components/SameNamesNotice.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { asNewRecipe, sameNames } from '../src/utils/builtInRecipes.ts';
import { demoRows } from '../src/utils/demoRows.ts';
import { stateText } from '../src/utils/demoRowText.ts';

const [FIRST, SECOND] = DEMO_RECIPES;
const copyOf = (builtIn, id, extra = {}) => ({
  ...asNewRecipe(builtIn),
  id,
  userId: 'owner',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});
const link = (builtInId, recipeId, extra = {}) => ({
  builtInId,
  recipeId,
  hidden: false,
  copiedPhoto: null,
  keepBoth: [],
  ...extra,
});
const noop = () => undefined;

function show(props) {
  render(h(SameNamesNotice, { titles: ['Soup'], busy: false, onUseMine: noop, onKeepBoth: noop, ...props }));
  return [...document.querySelectorAll('.md-notice-text p')].map(({ textContent }) => textContent);
}

afterEach(cleanup);

test('the notice counts the recipes and names the first five', () => {
  assert.deepEqual(show({ titles: ['Pancakes', 'Mexican Chili'] }), [
    '2 of your recipes have the same name as recipes that come with the app. Use yours in the demo instead?',
    'Pancakes, Mexican Chili',
  ]);
  cleanup();
  assert.deepEqual(show({ titles: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] }).at(1), 'A, B, C, D, E and 3 more');
  cleanup();
  assert.deepEqual(show({}).at(0), '1 of your recipes has the same name as a recipe that comes with the app. Use yours in the demo instead?');
  cleanup();
  assert.deepEqual(show({ titles: [] }), []);
});

test('each answer is its own button, and neither can be pressed while an action runs', () => {
  const pressed = [];
  const answers = { onUseMine: () => pressed.push('mine'), onKeepBoth: () => pressed.push('both') };
  show(answers);
  fireEvent.click(screen.getByRole('button', { name: 'Use mine' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep both' }));
  assert.deepEqual(pressed, ['mine', 'both']);
  cleanup();
  show({ ...answers, busy: true, failure: 'Not changed. No connection.' });
  assert.ok(screen.getAllByRole('button').every(({ disabled }) => disabled));
  assert.equal(screen.getByRole('alert').textContent, 'Not changed. No connection.');
});

test('a name that two recipes share is not offered, nor one that was answered or is linked', () => {
  const mine = copyOf(FIRST, 'a', { title: ` ${FIRST.title.toUpperCase()} ` });
  const offered = (recipes, links = []) => sameNames(recipes, links).map(({ recipeId }) => recipeId);
  assert.deepEqual(offered([mine]), ['a']);
  assert.deepEqual(offered([mine, copyOf(FIRST, 'b')]), []);
  assert.deepEqual(offered([mine], [link(FIRST.id, null, { keepBoth: ['a'] })]), []);
  assert.deepEqual(offered([mine], [link(FIRST.id, 'a')]), []);
  // It stands for another one already.
  assert.deepEqual(offered([mine], [link(SECOND.id, 'a')]), []);
  // The recipe that was linked is gone, so this one may take its place.
  assert.deepEqual(offered([mine], [link(FIRST.id, 'gone')]), ['a']);
});

test('after Use mine there is one row, which says Edited when it differs: nothing went out', () => {
  const mine = copyOf(FIRST, 'a', { notes: 'For Aunt May' });
  const rows = (links) =>
    demoRows({ recipes: [mine], publications: [], links }).filter(({ recipe }) => recipe.title === FIRST.title);
  assert.equal(rows([]).length, 2);
  const [row, ...others] = rows([link(FIRST.id, 'a')]);
  assert.deepEqual(others, []);
  assert.equal(stateText(row), 'Edited. Look at the notes before they go in');
});
