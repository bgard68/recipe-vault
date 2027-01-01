// The list of "Manage demo": what each row says for every state a recipe can be in, and what its controls do.
// A switch must never show what the demo does not do, so lists that contradict each other are here too.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { DemoList } from '../src/components/DemoList.tsx';
import { DemoNotice } from '../src/components/DemoNotice.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { useDemoRows } from '../src/hooks/useDemoRows.ts';
import { asNewRecipe, withoutCopy } from '../src/utils/builtInRecipes.ts';
import { demoRows, findRows } from '../src/utils/demoRows.ts';
import { inDemoText, NOT_KNOWN_YET, notLoadedText, stateText } from '../src/utils/demoRowText.ts';

const PHOTO = 'aaaaaaaaaaaaaaaa';
const OTHER_PHOTO = 'bbbbbbbbbbbbbbbb';
const STARTER = INITIAL_RECIPES[0];
/** One that only the demo has. */
const DEMO_ONLY = DEMO_RECIPES.find(({ id }) => !INITIAL_RECIPES.some((one) => one.id === id));
const DATES = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

const recipe = (id, title, extra = {}) => ({
  id,
  userId: 'owner',
  title,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  ...DATES,
  ...extra,
});
const copyOf = (builtIn, id, extra = {}) => ({ ...asNewRecipe(builtIn), id, userId: 'owner', ...DATES, ...extra });
const publication = (recipeId, extra = {}) => ({
  recipeId,
  publicId: 'seed-pub-0000000000000001',
  title: 'Any',
  inDemo: true,
  forNewAccounts: false,
  includesNotes: false,
  photo: null,
  publishedAt: '2026-01-02T00:00:00Z',
  changed: false,
  notesChanged: false,
  photoChanged: false,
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

const rowsOf = (recipes, publications = [], links = []) => demoRows({ recipes, publications, links });
const ownRows = (rows) => rows.filter(({ isOwn }) => isOwn);
/** The one row of the owner's: what it says, and whether its switch is on. */
function saysOf(recipes, publications, links) {
  const own = ownRows(rowsOf(recipes, publications, links));
  assert.equal(own.length, 1);
  return [stateText(own[0]), own[0].inDemo];
}

afterEach(cleanup);

test("an own recipe says whether it is in the demo and who gets it", () => {
  const soup = recipe('a', 'Soup');
  assert.deepEqual(saysOf([soup]), ['Not in the demo', false]);
  assert.deepEqual(saysOf([soup], [publication('a')]), ['In the demo', true]);
  assert.deepEqual(saysOf([soup], [publication('a', { forNewAccounts: true })]), [
    'In the demo. New accounts get it too',
    true,
  ]);
  assert.deepEqual(saysOf([soup], [publication('a', { inDemo: false, forNewAccounts: true })]), [
    'Not in the demo. New accounts get it',
    false,
  ]);
});

test('an edited recipe says who has the old version, and what to look at first', () => {
  const soup = recipe('a', 'Soup', { notes: 'New', photo: PHOTO });
  const edited = ({ photoChanged = false, ...extra } = {}) => [
    publication('a', {
      changed: true,
      includesNotes: true,
      photo: photoChanged ? OTHER_PHOTO : PHOTO,
      photoChanged,
      ...extra,
    }),
  ];
  assert.deepEqual(saysOf([soup], edited()), ['Edited. Demo shows the old version', true]);
  assert.deepEqual(saysOf([soup], edited({ notesChanged: true })), [
    'Edited. Look at the notes before they go in',
    true,
  ]);
  assert.deepEqual(saysOf([soup], edited({ photoChanged: true })), ['Edited. Look at the photo before it goes in', true]);
  assert.deepEqual(saysOf([soup], edited({ notesChanged: true, photoChanged: true, forNewAccounts: true })), [
    'Edited. Look at the notes and photo before they go in',
    true,
  ]);
  assert.deepEqual(saysOf([soup], edited({ forNewAccounts: true })), ['Edited. Demo shows the old version', true]);
  const onlyGiven = { inDemo: false, forNewAccounts: true };
  assert.deepEqual(saysOf([soup], edited(onlyGiven)), ['Edited. New accounts get the old version', false]);
  assert.deepEqual(saysOf([soup], edited({ ...onlyGiven, notesChanged: true })), [
    'Edited. Look at the notes before they go in',
    false,
  ]);
});

test('notes or a photo that are gone, or that the owner left out before, need no look', () => {
  const both = { changed: true, includesNotes: true, notesChanged: true, photo: PHOTO, photoChanged: true };
  const says = (extra, one) => saysOf([recipe('a', 'Soup', extra)], [publication('a', one)])[0];
  const update = 'Edited. Demo shows the old version';
  // The API counts what is gone as changed.
  assert.equal(says({}, both), update);
  assert.equal(says({ notes: 'New' }, both), 'Edited. Look at the notes before they go in');
  assert.equal(says({ photo: OTHER_PHOTO }, both), 'Edited. Look at the photo before it goes in');
  assert.equal(says({ notes: 'Mine', photo: PHOTO }, { changed: true }), update);
});

test('a starter that only new accounts get is edited whatever its photo is, and that is not asked about', () => {
  const links = [link(STARTER.id, 'c', { hidden: true })];
  const given = { inDemo: false, forNewAccounts: true, changed: true, appPhoto: true, photoChanged: true };
  const says = (extra, one) => saysOf([copyOf(STARTER, 'c', extra)], [publication('c', { ...given, ...one })], links);
  const old = ['Edited. New accounts get the old version', false];
  assert.deepEqual(says({ photo: OTHER_PHOTO }), old);
  assert.deepEqual(says({ photo: OTHER_PHOTO, notes: 'Mine' }, { includesNotes: true, notesChanged: true }), [
    'Edited. Look at the notes before they go in',
    false,
  ]);
  // The demo shows the app's version, which this is again, and new accounts still get the edited one.
  const shown = saysOf([copyOf(STARTER, 'c')], [publication('c', given)], [link(STARTER.id, 'c')]);
  assert.deepEqual(shown, ['Edited. New accounts get the old version', true]);
  // Edited against both: the demo comes first.
  const both = saysOf([copyOf(STARTER, 'c', { servings: 99 })], [publication('c', given)], [link(STARTER.id, 'c')]);
  assert.deepEqual(both, ['Edited. Demo shows the old version', true]);
});

test("one of the app's recipes without a copy is a row, on or turned off", () => {
  const find = (links) => rowsOf([], [], links).find(({ id }) => id === DEMO_ONLY.id);
  assert.equal(rowsOf([]).length, DEMO_RECIPES.length);
  assert.equal(stateText(find([])), 'In the demo. Comes with the app');
  assert.equal(find([]).inDemo, true);
  assert.equal(stateText(find([link(DEMO_ONLY.id, null, { hidden: true })])), 'Not in the demo. Comes with the app');
  assert.equal(find([link(DEMO_ONLY.id, null, { hidden: true })]).inDemo, false);
});

test("a copy is one row with the app's recipe, in the demo as long as it is the same", () => {
  const copy = copyOf(DEMO_ONLY, 'c', { rating: 5, favorite: true, photo: PHOTO });
  const linked = [link(DEMO_ONLY.id, 'c', { copiedPhoto: PHOTO })];
  assert.equal(rowsOf([copy], [], linked).length, DEMO_RECIPES.length);
  assert.deepEqual(saysOf([copy], [], linked), ['In the demo', true]);
  // Its photo was never uploaded: nothing of the owner's is in it.
  assert.deepEqual(saysOf([{ ...copy, photo: undefined }], [], linked), ['In the demo', true]);
  assert.deepEqual(saysOf([copy], [], [{ ...linked[0], hidden: true }]), ['Not in the demo', false]);
});

test("an edited copy that is not out yet is compared with the app's recipe", () => {
  const linked = [link(DEMO_ONLY.id, 'c', { copiedPhoto: PHOTO })];
  const says = (extra) => saysOf([copyOf(DEMO_ONLY, 'c', { photo: PHOTO, ...extra })], [], linked);
  assert.deepEqual(says({ servings: 99 }), ['Edited. Demo shows the old version', true]);
  assert.deepEqual(says({ notes: '' }).at(1), true);
  assert.deepEqual(says({ notes: 'For Aunt May' }), ['Edited. Look at the notes before they go in', true]);
  assert.deepEqual(says({ photo: OTHER_PHOTO }), ['Edited. Look at the photo before it goes in', true]);
  assert.deepEqual(says({ photo: OTHER_PHOTO, notes: 'For Aunt May' }), [
    'Edited. Look at the notes and photo before they go in',
    true,
  ]);
});

test('a turned off copy is off, whatever is still stored of it', () => {
  const copy = copyOf(STARTER, 'c', { servings: 99 });
  const off = [link(STARTER.id, 'c', { hidden: true })];
  // Off ends what is public in a second step, which can fail.
  assert.deepEqual(saysOf([copy], [publication('c', { changed: true })], off), ['Not in the demo', false]);
  assert.deepEqual(saysOf([copy], [publication('c', { inDemo: false, forNewAccounts: true })], off), [
    'Not in the demo. New accounts get it',
    false,
  ]);
});

test("a link to a deleted recipe is the app's recipe again, and stays off", () => {
  for (const hidden of [false, true]) {
    const rows = rowsOf([recipe('a', 'Soup')], [], [link(DEMO_ONLY.id, 'gone', { hidden })]);
    const row = rows.find(({ id }) => id === DEMO_ONLY.id);
    assert.equal(rows.length, DEMO_RECIPES.length + 1);
    assert.equal(row.isOwn, false);
    assert.equal(row.inDemo, !hidden);
  }
});

test('two links to one recipe make one row of it, and nothing disappears', () => {
  const [first, second] = DEMO_RECIPES;
  const rows = rowsOf([copyOf(first, 'c')], [], [link(first.id, 'c'), link(second.id, 'c')]);
  assert.equal(rows.length, DEMO_RECIPES.length);
  assert.equal(ownRows(rows).length, 1);
  assert.equal(rows.find(({ id }) => id === second.id).isOwn, false);
});

test("a link to a recipe that the app does not have leaves the owner's as it is", () => {
  const rows = rowsOf([recipe('a', 'Soup')], [], [link('seed-not-there', 'a', { hidden: true })]);
  assert.equal(rows.length, DEMO_RECIPES.length + 1);
  assert.equal(stateText(ownRows(rows)[0]), 'Not in the demo');
});

test('what is public of a recipe that is not in the list makes no row', () => {
  assert.equal(rowsOf([], [publication('gone')]).length, DEMO_RECIPES.length);
});

test('two recipes of one name are two rows with keys of their own, and a copy that is not linked is another', () => {
  const rows = rowsOf([copyOf(DEMO_ONLY, 'c'), copyOf(DEMO_ONLY, 'd')]);
  const same = rows.filter(({ recipe: { title } }) => title === DEMO_ONLY.title);
  assert.deepEqual(same.map(({ isOwn }) => isOwn).sort(), [false, true, true]);
  assert.equal(new Set(rows.map(({ key }) => key)).size, rows.length);
});

test("a sample of the owner's account is one row with the app's before it is linked", () => {
  const sample = copyOf(STARTER, STARTER.id);
  assert.equal(rowsOf([sample]).length, DEMO_RECIPES.length);
  assert.deepEqual(saysOf([sample]), ['In the demo', true]);
  const off = [link(STARTER.id, null, { hidden: true })];
  assert.deepEqual(saysOf([sample], [], off), ['Not in the demo', false]);
  // Off was said of the app's recipe alone, so the owner's own that is public does show.
  assert.deepEqual(saysOf([sample], [publication(STARTER.id)], off), ['In the demo', true]);
  // Kept beside the app's: two rows, as they were.
  const both = rowsOf([sample], [], [link(STARTER.id, null, { keepBoth: [STARTER.id] })]);
  assert.equal(both.length, DEMO_RECIPES.length + 1);
  assert.equal(new Set(both.map(({ key }) => key)).size, both.length);
});

test('no switch moves a row, and a copy takes the place and the key of the one it stands for', () => {
  const lists = [recipe('b', 'Same'), recipe('a', 'Same'), recipe('z', 'Ävatar'), recipe('y', 'zucchini')];
  const keys = (publications, links) => rowsOf(lists, publications, links).map(({ key }) => key);
  const before = keys([], []);
  assert.deepEqual(keys([publication('b'), publication('y')], [link(DEMO_ONLY.id, null, { hidden: true })]), before);
  const copied = rowsOf([...lists, copyOf(DEMO_ONLY, 'c')], [], [link(DEMO_ONLY.id, 'c')]);
  assert.deepEqual(copied.map(({ key }) => key), before);
});

test('the search finds words of a title in any order, without accents', () => {
  const rows = rowsOf([recipe('a', 'Crème of Tomato Soup')]);
  assert.deepEqual(findRows(rows, ' soup creme ').map(({ id }) => id), ['a']);
  assert.equal(findRows(rows, '').length, rows.length);
  assert.equal(findRows(rows, 'no such dish').length, 0);
});

test('nothing is a row, and so off, before both lists are known', () => {
  const ready = { status: 'ready' };
  const options = { recipes: [recipe('a', 'Soup')], ownList: ready, demo: ready, publications: [], links: [] };
  const stateOf = (extra) => renderHook(() => useDemoRows({ ...options, ...extra })).result.current;
  assert.equal(stateOf({}).rows.length, DEMO_RECIPES.length + 1);
  const failed = { status: 'failed', problem: 'No connection' };
  const loading = { status: 'loading' };
  assert.deepEqual(stateOf({ ownList: loading }), loading);
  assert.deepEqual(stateOf({ demo: loading }), loading);
  assert.deepEqual(stateOf({ ownList: failed, demo: loading }), failed);
  assert.deepEqual(stateOf({ demo: failed }), failed);
  assert.deepEqual(stateOf({ links: null }), { status: 'failed', problem: NOT_KNOWN_YET });
  assert.equal(notLoadedText('No connection'), 'This page could not be loaded. No connection.');
});

const noActions = { onSwitch: () => undefined, onUpdate: () => undefined, onNewAccounts: () => undefined, onOptions: () => undefined, onCopy: () => undefined };
function show(rows, extra = {}) {
  const props = {
    rows,
    search: '',
    actions: noActions,
    onCopyAll: () => undefined,
    working: null,
    busy: false,
    failures: new Map(),
    ...extra,
  };
  const { rerender } = render(h(DemoList, props));
  return (changed) => rerender(h(DemoList, { ...props, ...changed }));
}
const switchOf = (title) => screen.getByRole('switch', { name: `${title}, in the demo` });
const describedBy = (element) => document.getElementById(element.getAttribute('aria-describedby')).textContent;
const menuOf = (title) => {
  fireEvent.click(screen.getByRole('button', { name: `More for ${title}` }));
  return within(screen.getByRole('menu')).getAllByRole('menuitem');
};

test('the switch has one name, says its state, and moves only when the demo has changed', () => {
  const asked = [];
  const actions = { ...noActions, onSwitch: (row, on) => asked.push([row.id, on]) };
  const soup = recipe('a', 'Soup');
  const rerender = show(rowsOf([soup]), { actions, search: 'soup' });
  assert.equal(switchOf('Soup').checked, false);
  assert.equal(describedBy(switchOf('Soup')), 'Not in the demo');
  fireEvent.click(switchOf('Soup'));
  assert.deepEqual(asked, [['a', true]]);
  assert.equal(switchOf('Soup').checked, false);

  rerender({ working: 'a', busy: true });
  assert.equal(describedBy(switchOf('Soup')), 'Saving…');
  assert.ok(switchOf('Soup').disabled);
  assert.equal(switchOf('Soup').checked, false);

  rerender({ rows: rowsOf([soup], [publication('a')]) });
  assert.equal(switchOf('Soup').checked, true);
  assert.equal(describedBy(switchOf('Soup')), 'In the demo');
  fireEvent.click(switchOf('Soup'));
  assert.deepEqual(asked.at(-1), ['a', false]);
});

test('a failure is told in its row, and the switch is where the demo is', () => {
  const failures = new Map([['a', 'Not changed. No connection.']]);
  const rerender = show(rowsOf([recipe('a', 'Soup')], [publication('a')]), { search: 'soup', failures });
  assert.equal(screen.getByRole('alert').textContent, 'Not changed. No connection.');
  assert.equal(describedBy(switchOf('Soup')), 'Not changed. No connection.');
  assert.equal(switchOf('Soup').checked, true);
  rerender({ failures, working: 'a', busy: true });
  assert.equal(screen.queryByRole('alert'), null);
});

test('Update and Look are there only when something waits', () => {
  const pressed = [];
  const actions = { ...noActions, onUpdate: (row) => pressed.push(row.id) };
  const recipes = [recipe('a', 'Soup one'), recipe('b', 'Soup two', { notes: 'New' }), recipe('c', 'Soup three')];
  const edited = { changed: true, includesNotes: true };
  const out = [publication('a', edited), publication('b', { ...edited, notesChanged: true }), publication('c')];
  show(rowsOf(recipes, out), { search: 'soup', actions });
  fireEvent.click(screen.getByRole('button', { name: 'Update Soup one' }));
  fireEvent.click(screen.getByRole('button', { name: 'Look at Soup two' }));
  assert.deepEqual(pressed, ['a', 'b']);
  assert.equal(screen.queryByRole('button', { name: /^(Update|Look at) Soup three$/ }), null);
});

test('More offers what fits the recipe', () => {
  const given = [];
  const actions = { ...noActions, onNewAccounts: (row, give) => given.push([row.id, give]) };
  const labels = (items) => items.map(({ textContent }) => textContent);
  const check = (title, rows, expected) => {
    show(rows, { search: title, actions });
    const items = menuOf(title);
    assert.deepEqual(labels(items), expected);
    fireEvent.click(items[0]);
    cleanup();
  };
  const plain = recipe('a', 'Soup');
  const noted = recipe('a', 'Soup', { notes: 'Mine' });
  check('Soup', rowsOf([plain]), ['Give to new accounts']);
  check('Soup', rowsOf([plain], [publication('a', { forNewAccounts: true })]), ['Stop giving to new accounts']);
  check('Soup', rowsOf([noted], [publication('a')]), ['Give to new accounts', 'Notes and photo…']);
  // Not in the demo, so there is nothing to choose yet.
  check('Soup', rowsOf([noted]), ['Give to new accounts']);
  const starter = copyOf(STARTER, 'c', { title: 'My own stew' });
  const linked = [link(STARTER.id, 'c')];
  check('My own stew', rowsOf([starter], [], linked), ['Give my version to new accounts']);
  check('My own stew', rowsOf([starter], [publication('c', { forNewAccounts: true })], linked), [
    "Give the app's version to new accounts",
  ]);
  check(DEMO_ONLY.title, rowsOf([]), ['Copy to my recipes']);
  assert.deepEqual(given, [['a', true], ['a', false], ['a', true], ['a', true], ['c', true], ['c', false]]);
});

test('24 recipes are shown first, and the focus goes to the first that Show more adds', () => {
  const many = Array.from({ length: 30 }, (_, i) => recipe(`r${i}`, `Aa ${String(i).padStart(2, '0')}`));
  const rerender = show(rowsOf(many), { search: 'aa' });
  assert.equal(screen.getAllByRole('switch').length, 24);
  fireEvent.click(screen.getByRole('button', { name: 'Show 6 more' }));
  assert.equal(screen.getAllByRole('switch').length, 30);
  assert.ok(document.activeElement === switchOf('Aa 24'), 'the focus is on the first new switch');
  assert.equal(screen.queryByRole('button', { name: /^Show/ }), null);
  rerender({ search: 'a' });
  assert.equal(screen.getAllByRole('switch').length, 24);
});

test("the last line counts the app's recipes without a copy, and is gone without any", () => {
  let copied = 0;
  const rerender = show(rowsOf([]), { onCopyAll: () => copied++ });
  const count = DEMO_RECIPES.length;
  assert.ok(screen.getByText(`${count} recipes come with the app. Copy them to change them.`));
  fireEvent.click(screen.getByRole('button', { name: `Copy all ${count}` }));
  assert.equal(copied, 1);
  const copies = DEMO_RECIPES.map((one, i) => copyOf(one, `c${i}`));
  const links = DEMO_RECIPES.map(({ id }, i) => link(id, `c${i}`));
  rerender({ rows: rowsOf(copies, [], links) });
  assert.equal(screen.queryByText(/with the app/), null);
});

test("the app's recipe is not offered for copying while the owner has one or more of its name", () => {
  const { title } = DEMO_ONLY;
  const cases = {
    'one that the owner kept beside it': [[copyOf(DEMO_ONLY, 'c')], [link(DEMO_ONLY.id, null, { keepBoth: ['c'] })]],
    'two of one name': [[copyOf(DEMO_ONLY, 'c'), copyOf(DEMO_ONLY, 'd', { title: title.toUpperCase() })], []],
  };
  for (const [name, [recipes, links]] of Object.entries(cases)) {
    const rows = rowsOf(recipes, [], links);
    const appRow = rows.find(({ isOwn, id }) => !isOwn && id === DEMO_ONLY.id);
    // As many as the copying itself would add.
    const count = withoutCopy(recipes, links).length;
    assert.equal(count, DEMO_RECIPES.length - 1, name);
    show([appRow]);
    assert.ok(switchOf(title), name);
    // Neither More nor the line that offers to copy: the switch is all there is to press.
    assert.equal(screen.queryAllByRole('button').length, 0, name);
    cleanup();
    show(rows);
    assert.ok(screen.getByRole('button', { name: `Copy all ${count}` }), name);
    cleanup();
  }
  // Gone from the owner's list, it can be copied again, whatever was answered about it.
  const again = rowsOf([], [], [link(DEMO_ONLY.id, null, { keepBoth: ['c'] })]);
  show(again, { search: title });
  assert.deepEqual(menuOf(title).map(({ textContent }) => textContent), ['Copy to my recipes']);
});

test('a title is text, whatever is in it', () => {
  const title = '<img src=x onerror=alert(1)> “Soup”';
  show(rowsOf([recipe('a', title)]), { search: 'onerror' });
  assert.equal(document.querySelector('img[src="x"]'), null);
  assert.ok(switchOf(title));
});

const notice = (props) => {
  const { container } = render(
    h(
      DemoNotice,
      { rows: [], progress: null, result: null, failures: new Map(), busy: false, onUpdateAll: () => undefined, ...props },
      'NAMES'
    )
  );
  const said = [...container.querySelectorAll('p')].map(({ textContent }) => textContent).join('\n') || container.textContent;
  const button = container.querySelector('button')?.textContent ?? null;
  cleanup();
  return [said, button];
};

test('there is one notice: the first that applies', () => {
  const edited = { changed: true, includesNotes: true };
  const recipes = [recipe('a', 'Soup'), recipe('b', 'Stew', { notes: 'New' })];
  const safe = rowsOf(recipes, [publication('a', edited)]);
  const mixed = rowsOf(recipes, [publication('a', edited), publication('b', { ...edited, notesChanged: true })]);
  const look = rowsOf(recipes, [publication('b', { ...edited, notesChanged: true })]);
  assert.deepEqual(notice({ rows: rowsOf(recipes) }), ['NAMES', null]);
  assert.deepEqual(notice({ rows: look }), ['1 recipe has new notes or a new photo.\nLook at: Stew', null]);
  assert.deepEqual(notice({ rows: safe }), ['You edited 1 recipe.\nThe demo shows the old version.', 'Update all']);
  assert.deepEqual(notice({ rows: mixed }), ['You edited 2 recipes.\nThe demo shows the old versions.', 'Update all']);
  const given = publication('a', { ...edited, inDemo: false, forNewAccounts: true });
  assert.deepEqual(notice({ rows: rowsOf(recipes, [given]) }), [
    'You edited 1 recipe.\nThe old version is still in use.',
    'Update all',
  ]);
  assert.deepEqual(notice({ rows: rowsOf(recipes, [given, publication('b', edited)]) }), [
    'You edited 2 recipes.\nThe old versions are still in use.',
    'Update all',
  ]);
  const result = { updated: 2, failed: 1 };
  const failures = new Map([['b', 'This recipe is too large.']]);
  assert.deepEqual(notice({ rows: mixed, result, failures }), [
    '2 recipes are updated, 1 is not.\nNot updated: Stew',
    'Try again',
  ]);
  // The one that failed was deleted meanwhile.
  assert.deepEqual(notice({ rows: mixed, result, failures: new Map([['gone', 'Why']]) }), [
    '2 recipes are updated, 1 is not.',
    'Try again',
  ]);
  assert.deepEqual(notice({ rows: mixed, result: { problem: 'No connection' } }), [
    'Nothing was updated.\nNo connection.',
    'Try again',
  ]);
  const progress = { done: 1, total: 5, title: 'Chili' };
  assert.deepEqual(notice({ rows: mixed, result, progress }), ['Updating…\n2 of 5: Chili', null]);
  assert.deepEqual(notice({ progress: { ...progress, total: 0 } }), ['Updating…', null]);
});

test('a notice names three recipes and counts the others', () => {
  const named = (count, more = {}) => {
    const letters = [...'ABCDE'].slice(0, count);
    const extra = { changed: true, ...more };
    const recipes = letters.map((name) => recipe(name, name, { notes: 'New' }));
    const rows = rowsOf(recipes, letters.map((name) => publication(name, extra)));
    const failures = new Map(letters.map((name) => [name, 'Why']));
    return { rows, failures, result: { updated: 0, failed: count } };
  };
  const second = (props) => notice(props)[0].split('\n')[1];
  const look = { includesNotes: true, notesChanged: true };
  for (const [count, names] of [[3, 'A, B, C'], [4, 'A, B, C and 1 more'], [5, 'A, B, C and 2 more']]) {
    assert.equal(second({ rows: named(count, look).rows }), `Look at: ${names}`);
    assert.equal(second(named(count)), `Not updated: ${names}`);
  }
});

test('the line under the heading counts what the demo shows', () => {
  const rows = rowsOf([recipe('a', 'Soup')], [publication('a')], [link(DEMO_ONLY.id, null, { hidden: true })]);
  assert.equal(
    inDemoText(rows.filter(({ inDemo }) => inDemo).length),
    `${DEMO_RECIPES.length} recipes are in the demo.`
  );
  assert.equal(inDemoText(1), '1 recipe is in the demo.');
});

test('the menu cannot start a second action while one runs', async () => {
  show(rowsOf([recipe('a', 'Soup')]), { search: 'soup', busy: true });
  await act(async () => undefined);
  assert.ok(menuOf('Soup').every(({ disabled }) => disabled));
});
