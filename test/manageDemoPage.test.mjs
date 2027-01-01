// The page "Manage demo" around its list: what goes once the owner has read it or is looking for something, and
// where the focus is after a copy. Its actions are played here.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { ManageDemoView } from '../src/components/ManageDemoView.tsx';
import { asNewRecipe } from '../src/utils/builtInRecipes.ts';
import { demoRows } from '../src/utils/demoRows.ts';

afterEach(cleanup);

const DATES = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
/** The first row of the page while the owner has no recipes. */
const FIRST = demoRows({ recipes: [], publications: [], links: [] })[0].recipe;
const mine = { ...asNewRecipe(FIRST), ...DATES, id: 'mine', userId: 'owner' };
const COPIED = 'Copied "Soup".';

/** What the page gets, with nothing going on. */
function manageWith({ adding = {}, demo = {}, ...publications } = {}) {
  const nothing = async () => undefined;
  return {
    ownList: { status: 'ready' },
    reloadOwnList: () => undefined,
    publications: { status: 'ready', publications: [], busy: false, linking: false, progress: null, reload: () => undefined, ...publications },
    adding: { adding: false, progress: null, note: '', ...adding },
    demo: {
      builtIns: [],
      offers: [],
      question: { recipe: null },
      updated: null,
      failures: new Map(),
      working: null,
      ...Object.fromEntries(
        ['turnOn', 'turnOff', 'update', 'updateAll', 'setForNewAccounts', 'openOptions', 'copy', 'takeMine', 'keepBoth'].map(
          (name) => [name, nothing]
        )
      ),
      ...demo,
    },
  };
}
function open(given, recipes = []) {
  const page = (next, list) => h(ManageDemoView, { manage: manageWith(next), recipes: list });
  const { rerender } = render(page(given, recipes));
  return (next, list = recipes) => rerender(page(next, list));
}
const search = (value) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search all recipes' }), { target: { value } });
const copyAll = () => screen.queryAllByRole('button', { name: /^Copy (all )?\d+$/ }).length;
const noteIsThere = () => screen.getByRole('status').textContent.includes(COPIED);
const firstSwitch = () => screen.getByRole('switch', { name: `${FIRST.title}, in the demo` });
const copying = { adding: { adding: true, note: 'Copying…' } };
const copied = { adding: { note: COPIED } };

test('the offer to copy all is not under what a search has found', () => {
  open();
  assert.equal(copyAll(), 1);
  assert.equal(screen.queryAllByText(/^\d+ recipes come with the app\./).length, 1);
  search(FIRST.title);
  assert.equal(copyAll(), 0);
  assert.equal(screen.queryAllByText(/^\d+ recipes come with the app\./).length, 0);
  search('  ');
  assert.equal(copyAll(), 1);
});

test('what was copied is said until the owner searches or does something else, and is said of the next copy again', () => {
  const change = open();
  for (const goOn of [() => search('a'), () => fireEvent.click(firstSwitch())]) {
    search('');
    change(copying);
    change(copied);
    assert.ok(noteIsThere());
    goOn();
    assert.equal(noteIsThere(), false);
  }
  // A search while it still copies does not take away what comes of it.
  search('');
  change(copying);
  search('a');
  change(copied);
  assert.ok(noteIsThere());
});

test('after a copy the focus stays on More, and goes to the switch when the row has no More any more', () => {
  const start = () => {
    const change = open();
    const more = screen.getByRole('button', { name: `More for ${FIRST.title}` });
    more.focus();
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy to my recipes' }));
    change(copying);
    return change;
  };
  const focused = () => document.activeElement.getAttribute('aria-label');

  const linked = { builtIns: [{ builtInId: FIRST.id, recipeId: 'mine', hidden: false, copiedPhoto: null, keepBoth: [] }] };
  const change = start();
  // Saved, but not linked yet: for a moment the app's recipe is a row without More, which had the focus.
  change(copying, [mine]);
  change({ ...copied, linking: true }, [mine]);
  assert.equal(screen.queryAllByRole('button', { name: `More for ${FIRST.title}` }).length, 1, "only the copy's");
  change({ ...copied, demo: linked }, [mine]);
  assert.equal(focused(), `More for ${FIRST.title}`);
  cleanup();

  // The copy is there but does not stand for the app's yet, so these are two rows, and the app's has no More.
  start()(copied, [mine]);
  assert.equal(focused(), `${FIRST.title}, in the demo`);
  assert.ok(document.activeElement.id.includes(FIRST.id), 'in the row that was pressed');
});

test('which recipes were not updated is read out too', () => {
  const failures = new Map([['mine', 'This recipe is too large.']]);
  open({ demo: { updated: { updated: 2, failed: 1 }, failures } }, [mine]);
  assert.match(screen.getByRole('status').textContent, /2 recipes are updated, 1 is not\. Not updated: /);
  assert.ok(screen.getByRole('status').textContent.endsWith(FIRST.title));
});
