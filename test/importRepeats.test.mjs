// Importing recipes that the list already has: which ones count as the same, and what the user is
// asked before anything is saved.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { ImportRepeatsDialog } from '../src/components/ImportRepeatsDialog.tsx';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { useImportExport } from '../src/hooks/useImportExport.ts';
import { useImportRepeats } from '../src/hooks/useImportRepeats.ts';
import { importMessage } from '../src/utils/importMessage.ts';
import { importEntries } from '../src/utils/importPlan.ts';
import { splitRepeats } from '../src/utils/importRepeats.ts';

const [SHAKSHUKA, PASTA] = INITIAL_RECIPES;
const copyOf = (value) => JSON.parse(JSON.stringify(value));
const titlesOf = (entries) => entries.map((e) => e.title);
const split = (file, listed = INITIAL_RECIPES) => splitRepeats(importEntries(copyOf(file)), listed);

test('an exported list is recognised whole, whatever its ids, owner and dates', () => {
  const elsewhere = INITIAL_RECIPES.map((r, i) => ({
    ...r,
    id: `other-${i}`,
    userId: 'someone',
    createdAt: '2020-01-01T00:00:00Z',
    updatedAt: '2020-01-01T00:00:00Z',
    ingredients: r.ingredients.map((ing, n) => ({ ...ing, id: `x${n}` })),
  }));
  const { repeated, fresh } = split(elsewhere);
  assert.deepEqual([repeated.length, fresh.length], [INITIAL_RECIPES.length, 0]);
});

test('a recipe that differs in any content is not the same', () => {
  const [first, ...others] = SHAKSHUKA.ingredients;
  const changes = {
    title: 'Shakshuka',
    description: 'Mine.',
    category: 'Dinner',
    difficulty: 'Hard',
    prepTime: 11,
    cookTime: 26,
    servings: 5,
    rating: 1,
    favorite: !SHAKSHUKA.favorite,
    tags: ['brunch'],
    steps: [...SHAKSHUKA.steps].reverse(),
    notes: '',
    imageUrl: 'https://example.com/a.jpg',
    sourceUrl: 'https://example.com/a',
    ingredients: [{ ...first, amount: '3' }, ...others],
  };
  // Every field of a recipe but its ids, owner and dates is tried here.
  const content = Object.keys(SHAKSHUKA).filter((k) => !['id', 'userId', 'createdAt', 'updatedAt'].includes(k));
  assert.deepEqual(content.filter((k) => !(k in changes)), []);
  for (const [field, value] of Object.entries(changes)) {
    assert.deepEqual(split([{ ...SHAKSHUKA, [field]: value }]).repeated, [], field);
  }
  for (const change of [{ unit: 'cup' }, { item: 'butter' }]) {
    assert.deepEqual(split([{ ...SHAKSHUKA, ingredients: [{ ...first, ...change }, ...others] }]).repeated, []);
  }
});

test('what the import would clean up makes no difference', () => {
  const untidy = { ...PASTA, title: `  ${PASTA.title} `, tags: PASTA.tags.map((t) => t.toUpperCase()) };
  assert.equal(split([untidy]).repeated.length, 1);
  // An old http link stays in the list, but no import can bring it.
  const old = { ...PASTA, sourceUrl: 'http://example.com/pasta' };
  assert.equal(split([old], [old]).repeated.length, 1);
});

test('comparing the largest list with a far larger file takes little time', () => {
  // As long as the API allows notes to be, and different only in the last character.
  const long = (i) => ({ ...PASTA, notes: `${'x'.repeat(20_000)}${String(i).padStart(6, '0')}` });
  const listed = Array.from({ length: 1000 }, (_, i) => long(i));
  const entries = importEntries(Array.from({ length: 5000 }, (_, i) => long(i + 500)));
  const started = performance.now();
  const { repeated, fresh } = splitRepeats(entries, listed);
  const took = performance.now() - started;
  assert.deepEqual([repeated.length, fresh.length], [500, 4500]);
  assert.ok(took < 10_000, `${Math.round(took)} ms`);
});

test('the closing message counts the recipes left out', () => {
  const done = { total: 2, imported: 2, droppedLinks: 0, tooLarge: [], failure: null };
  assert.equal(importMessage({ ...done, skipped: 3 }), 'Imported 2 recipes. 3 already in your list were skipped.');
  assert.equal(importMessage({ ...done, skipped: 1 }), 'Imported 2 recipes. 1 already in your list was skipped.');
  const [entry] = importEntries([{ title: 'A' }]);
  const failure = { error: new Error('Down.'), chunk: [entry] };
  assert.match(
    importMessage({ ...done, imported: 0, skipped: 3, failure }),
    /^Imported 0 of 2 recipes\. 3 already in your list were skipped\. 2 not imported: Down\. The file still holds the rest/
  );
});

// From here on: the hook and the dialog, wired as App wires them.

const originalError = console.error;
let restoreApi = () => undefined;
beforeEach(() => {
  console.error = () => undefined; // Failed imports are logged by design.
});
afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
  setCurrentSession(null);
  mock.timers.reset();
  console.error = originalError;
});

/** An import endpoint that replays a key it knows; `answer(request)` may answer instead. */
function importServer(answer = () => undefined) {
  const state = { requests: [], saved: [] };
  const completed = new Map();
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: async (_url, init) => {
        const key = new Headers(init.headers).get('Idempotency-Key');
        const { recipes } = JSON.parse(init.body);
        state.requests.push({ key, titles: titlesOf(recipes) });
        const early = answer(state.requests.length);
        if (early) return early;
        if (!completed.has(key)) {
          completed.set(key, recipes.map((r) => ({ ...r, id: `id-${state.saved.push(r.title)}` })));
        }
        return new Response(JSON.stringify({ recipes: completed.get(key), etags: {} }), { status: 201 });
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  });
  return state;
}

function show(initial = INITIAL_RECIPES) {
  const view = { notes: [], generation: 0, recipes: initial };
  function Harness() {
    const [recipes, setRecipes] = useState(initial);
    const [versions] = useState(() => new RecipeVersions());
    const repeats = useImportRepeats();
    const hook = useImportExport({
      recipes,
      askAboutRepeats: repeats.ask,
      storageMode: 'cosmos',
      captureSession: () => {
        const started = view.generation;
        return () => started === view.generation;
      },
      notify: (message) => view.notes.push(message),
      setRecipes,
      versions,
    });
    Object.assign(view, { recipes, setRecipes, hook });
    return h('div', null, h('button', { disabled: hook.importing }, 'Import'), h(ImportRepeatsDialog, { repeats }));
  }
  const { rerender, unmount } = render(h(Harness));
  /** Picks a file, and waits until the import has ended or asks something. */
  const pick = async (backup) => {
    const text = JSON.stringify(backup);
    act(() => void view.hook.handleImportFile({ target: { value: 'x', files: [{ text: async () => text }] } }));
    await waitFor(() => assert.equal(isOpen() || !view.hook.importing, true));
    // The dialog is in the page a moment before it takes the focus and listens for Escape.
    await waitFor(() => assert.equal(!isOpen() || screen.getByRole('dialog').contains(document.activeElement), true));
  };
  const press = async (name) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => assert.equal(view.hook.importing, false));
  };
  return Object.assign(view, { pick, press, unmount, rerender: () => rerender(h(Harness)) });
}

const isOpen = () => screen.queryByRole('dialog') !== null;
const words = () => document.getElementById('import-repeats-description').textContent;
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent).filter((name) => name !== 'Import');
const PIE = { title: 'Pie' };
const CAKE = { title: 'Cake' };
const partial = [SHAKSHUKA, PIE, PASTA, CAKE];

test('a file with new recipes only is imported without a question', async () => {
  const server = importServer();
  const view = show();
  await view.pick([PIE, CAKE]);
  assert.equal(isOpen(), false);
  assert.deepEqual([server.saved, view.notes], [['Pie', 'Cake'], ['Imported 2 recipes']]);
});

test('some already listed: nothing is sent before the answer, and the default imports only the new ones', async () => {
  const server = importServer();
  const view = show();
  await view.pick(partial);
  assert.equal(screen.getByRole('dialog', { name: 'Already in your list' }) !== null, true);
  assert.equal(
    words(),
    '2 of the 4 recipes in this file are already in your list: “Smoky Tomato Shakshuka” and “Creamy Lemon Garlic Pasta”.'
  );
  assert.deepEqual(buttons(), ['Import 2 new recipes', 'Import all 4', 'Cancel']);
  assert.equal(document.activeElement.textContent, 'Import 2 new recipes');
  assert.equal(server.requests.length, 0);

  await view.press('Import 2 new recipes');
  assert.equal(isOpen(), false);
  assert.deepEqual(server.saved, ['Pie', 'Cake']);
  assert.deepEqual(view.notes, ['Imported 2 recipes. 2 already in your list were skipped.']);
});

test('"Import all" adds the copies too', async () => {
  const server = importServer();
  const view = show();
  await view.pick(partial);
  await view.press('Import all 4');
  assert.deepEqual(server.saved, titlesOf(partial));
  assert.deepEqual(view.notes, ['Imported 4 recipes']);
});

test('the whole file already listed: it says so, and Close imports nothing', async () => {
  const server = importServer();
  const view = show();
  await view.pick(INITIAL_RECIPES);
  const count = INITIAL_RECIPES.length;
  assert.equal(words(), `All ${count} recipes in this file are already in your list. There is nothing new to import.`);
  assert.deepEqual(buttons(), [`Import all ${count}`, 'Close']);
  assert.equal(document.activeElement.textContent, 'Close');
  await view.press('Close');
  assert.deepEqual([server.requests, view.notes, view.recipes.length], [[], [], count]);

  await view.pick([PASTA]);
  assert.equal(words(), 'The recipe in this file is already in your list. There is nothing new to import.');
  assert.deepEqual(buttons(), ['Import it again', 'Close']);
});

test('each choice says what it does, with the right numbers', async () => {
  importServer();
  const view = show();
  const ONLY_NEW =
    'Skips recipes that are exactly the same. If you changed one since the backup, the old version is added too.';
  const cases = [
    [partial, [ONLY_NEW, 'Imports all 4, with another copy of the 2 above.']],
    [[PASTA, PIE], [ONLY_NEW, 'Imports all 2, with another copy of the one above.']],
    [[PASTA, SHAKSHUKA], ['Adds another copy of each.']],
    [[PASTA], ['Adds another copy.']],
  ];
  for (const [file, texts] of cases) {
    await view.pick(file);
    assert.deepEqual([...document.querySelectorAll('.security-card p')].map((p) => p.textContent), texts);
    await act(async () => void fireEvent.keyDown(document, { key: 'Escape' }));
  }
});

test('Escape and Cancel import nothing, and the focus goes back to where it was', async () => {
  const server = importServer();
  const view = show();
  for (const leave of [() => fireEvent.keyDown(document, { key: 'Escape' }), () => fireEvent.click(screen.getByText('Cancel'))]) {
    screen.getByRole('button', { name: 'Import' }).focus();
    await view.pick(partial);
    await act(async () => leave());
    assert.deepEqual([isOpen(), view.hook.importing], [false, false]);
    assert.equal(document.activeElement.textContent, 'Import');
  }
  assert.deepEqual([server.requests, view.notes], [[], []]);
});

test('titles from the file are shown as text, shortened, and only the first three', async () => {
  importServer();
  const titles = ['<img src=x onerror=alert(1)>', 'y'.repeat(200), 'C', 'D', 'E'];
  const listed = titles.map((title, i) => ({ ...PASTA, id: `r${i}`, title }));
  const view = show(listed);
  await view.pick([...listed, PIE]);
  assert.equal(document.querySelector('[role="dialog"] img') === null, true);
  assert.equal(
    words(),
    `5 of the 6 recipes in this file are already in your list: “${titles[0]}”, “${'y'.repeat(40)}…”, “C” and 2 more.`
  );
});

for (const how of ['sign-out', 'unmount']) {
  test(`${how} while the question is open closes it and imports nothing`, async () => {
    const server = importServer();
    const view = show();
    await view.pick(partial);
    assert.equal(isOpen(), true);
    await act(async () => {
      if (how === 'unmount') view.unmount();
      else {
        view.generation += 1;
        view.rerender();
      }
    });
    assert.equal(isOpen(), false);
    assert.deepEqual([server.requests, view.notes], [[], []]);
  });
}

const BIG = Array.from({ length: 150 }, (_, i) => ({ title: `R${i}` }));

test('an import that stopped half-way goes on with the same requests and no second question', async () => {
  let broken = true;
  const server = importServer((number) =>
    broken && number === 2 ? new Response('{"error":"Down."}', { status: 500 }) : undefined
  );
  const view = show();
  // One recipe is left out, so the second request differs from what the whole file would give.
  const file = [PASTA, ...BIG];
  await view.pick(file);
  await view.press('Import 150 new recipes');
  assert.equal(view.recipes.length, INITIAL_RECIPES.length + 100);

  broken = false;
  await view.pick(file);
  assert.equal(isOpen(), false);
  assert.deepEqual(server.requests.slice(2), server.requests.slice(0, 2));
  assert.equal(new Set(server.saved).size, server.saved.length, 'nothing is saved twice');
  assert.equal(view.recipes.length, INITIAL_RECIPES.length + 150);
  assert.equal(view.notes[1], 'Imported 150 recipes. 1 already in your list when this import began was skipped.');

  // It is complete now, so the same file is a new import.
  await view.pick(file);
  assert.equal(words(), 'All 151 recipes in this file are already in your list. There is nothing new to import.');
});

test('after a try that saved nothing it compares again: a recipe deleted meanwhile is new', async () => {
  let full = true;
  const server = importServer(() => (full ? new Response('{"error":"Full."}', { status: 500 }) : undefined));
  const view = show();
  await view.pick(partial);
  await view.press('Import all 4');
  assert.match(view.notes[0], /^Imported 0 of 4 recipes\. 4 not imported: Full\./);

  // The user makes room, as told, and may now choose otherwise.
  full = false;
  act(() => view.setRecipes((prev) => prev.filter((r) => r.title !== PASTA.title)));
  await view.pick(partial);
  assert.deepEqual(buttons(), ['Import 3 new recipes', 'Import all 4', 'Cancel']);
  await view.press('Import 3 new recipes');
  assert.deepEqual(server.saved, ['Pie', PASTA.title, 'Cake']);
  assert.equal(view.notes[1], 'Imported 3 recipes. 1 already in your list was skipped.');
});

test('a first try that may have been saved is repeated as it was, without a question', async () => {
  let lost = true;
  const server = importServer(() => (lost ? new Response('{"error":"Gone."}', { status: 503 }) : undefined));
  const view = show();
  await view.pick(partial);
  await view.press('Import 2 new recipes');
  assert.match(view.notes[0], /2 not confirmed as imported/);

  lost = false;
  await view.pick(partial);
  assert.equal(isOpen(), false);
  assert.equal(new Set(server.requests.map((r) => r.key)).size, 1);
  assert.deepEqual(server.saved, ['Pie', 'Cake']);
  assert.equal(view.notes[1], 'Imported 2 recipes. 2 already in your list when this import began were skipped.');
});

test('it asks again once the server has forgotten the keys, for another user, and after a delete-all', async () => {
  mock.timers.enable({ apis: ['Date'] });
  const server = importServer((number) => (number % 2 === 0 ? new Response('{"error":"Down."}', { status: 500 }) : undefined));
  const changes = {
    'a day later': () => mock.timers.tick(24 * 60 * 60_000),
    'another user': () => setCurrentSession({ userId: 'bob', provider: 'entra-external-id', storage: 'cosmos' }),
    'a delete-all': (view) => view.hook.forgetSubmissions(),
  };
  for (const [name, change] of Object.entries(changes)) {
    server.requests.length = 0;
    const view = show();
    await view.pick(BIG);
    assert.match(view.notes[0], /^Imported 100 of 150/, name);
    change(view);
    await view.pick(BIG);
    assert.equal(isOpen(), true, name);
    assert.deepEqual(buttons(), ['Import 50 new recipes', 'Import all 150', 'Cancel']);
    cleanup();
  }
});
