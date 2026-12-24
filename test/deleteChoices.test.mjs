// "Delete my data": the user chooses recipes, meal plan, shopping list or everything, and exactly
// that is deleted. The dialog is the one App.tsx renders, over the real useDeleteAllData hook and the
// real API client; only the token source and fetch underneath are replaced.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { deleteAllMyDataRequest } from '../src/api/recipeRequests.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { deleteAllMyData, loadRecipes, replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { DeleteAllDataDialog, DeleteAllDataModal } from '../src/components/DeleteAllDataDialog.tsx';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { useMealPlan } from '../src/hooks/useMealPlan.ts';
import { useShoppingList } from '../src/hooks/useShoppingList.ts';
import { trackWrite } from '../src/utils/writesInFlight.ts';
import { fakeMsal } from './support/fakeMsal.mjs';

const PLAN = { entries: [{ id: 'e1', date: '2026-12-24', recipeId: 'a', title: 'Soup', servings: 2 }] };
const LIST = { items: [{ id: 'i1', amount: '1', unit: '', item: 'Leek', checked: true, sources: [] }] };
const EMPTY = { mealPlan: { entries: [] }, shoppingList: { items: [] } };

/** Every choice, with the button and the message the designer specified for it (2 recipes). */
const COMBINATIONS = [
  { parts: ['recipes'], button: 'Delete recipes', message: 'Deleted 2 recipes' },
  { parts: ['mealPlan'], button: 'Delete meal plan', message: 'Deleted your meal plan' },
  { parts: ['shoppingList'], button: 'Delete shopping list', message: 'Deleted your shopping list' },
  {
    parts: ['recipes', 'mealPlan'],
    button: 'Delete recipes and meal plan',
    message: 'Deleted 2 recipes and your meal plan',
  },
  {
    parts: ['recipes', 'shoppingList'],
    button: 'Delete recipes and shopping list',
    message: 'Deleted 2 recipes and your shopping list',
  },
  {
    parts: ['mealPlan', 'shoppingList'],
    button: 'Delete meal plan and shopping list',
    message: 'Deleted your meal plan and shopping list',
  },
  {
    parts: ['recipes', 'mealPlan', 'shoppingList'],
    button: 'Delete everything',
    message: 'Deleted 2 recipes, your meal plan and your shopping list',
  },
];
const BOXES = { everything: 'Everything', recipes: /^Recipes/, mealPlan: /^Meal plan/, shoppingList: /^Shopping list/ };

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const wait = (ms) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const realConsoleError = console.error;
const realFetch = globalThis.fetch;
let requests;
let restores;

beforeEach(() => {
  requests = [];
  restores = [];
  localStorage.clear();
  sessionStorage.clear();
  // The failures scripted here are logged by design; anything else still shows.
  console.error = (...args) => {
    if (!String(args[0]).startsWith('[recipe-vault]')) realConsoleError(...args);
  };
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  setCurrentSession(null);
  console.error = realConsoleError;
  globalThis.fetch = realFetch;
  window.history.replaceState(null, '', '/');
});

/** The API's answer to a delete of these parts (AccountEndpoints.cs). */
const deleted = (parts, deletedCount = 2) => json(200, { deletedCount, deletedParts: parts });

/** Answers the delete requests, and records each as { parts, confirm }. `respond` gets the parts. */
function serve(respond = (parts) => deleted(parts)) {
  const fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    assert.equal(`${init.method} ${pathname}`, 'DELETE /api/me/data');
    requests.push({
      parts: searchParams.get('parts'),
      confirm: new Headers(init.headers).get('X-Confirm-Delete-All'),
    });
    return await respond(searchParams.get('parts').split(','));
  };
  restores.push(
    replaceApiDependenciesForTests({
      getToken: async () => 'token',
      retry: { fetch, sleep: async () => undefined, random: () => 0 },
    })
  );
}

/** A document whose calls are recorded. `state` overrides its snapshot. */
function fakeDocument(value, state = {}) {
  const calls = [];
  const record = (name) => () => void calls.push(name);
  return {
    calls,
    value,
    status: 'ready',
    saving: false,
    problem: null,
    hold: async () => void calls.push('hold'),
    release: record('release'),
    clear: record('clear'),
    reload: record('reload'),
    ...state,
  };
}

/** The hook and its dialog, over two recipes with recipe "a" open. `events` is what it touched. */
function setup({ mealPlan = {}, shoppingList = {}, ...options } = {}) {
  const documents = {
    mealPlan: fakeDocument(PLAN, mealPlan),
    shoppingList: fakeDocument(LIST, shoppingList),
  };
  const view = { documents, events: [], notes: [], hook: null, isCurrent: () => true };
  function Harness(props) {
    const [recipes, setRecipes] = useState([{ id: 'a' }, { id: 'b' }]);
    const [selected, setSelectedRecipe] = useState({ id: 'a' });
    const [versions] = useState(() => {
      const known = new RecipeVersions();
      known.set('a', '"1"');
      return known;
    });
    view.hook = useDeleteAllData({
      storageMode: 'cosmos',
      captureSession: () => view.isCurrent,
      notify: (message) => view.notes.push(message),
      setRecipes,
      setSelectedRecipe,
      versions,
      reloadRecipes: () => view.events.push('reload recipes'),
      onDeleted: () => view.events.push('onDeleted'),
      writesInFlight: false,
      recipeCount: 2,
      documents,
      ...props,
    });
    view.recipes = () => ({ list: recipes.length, open: selected?.id ?? null, versions: versions.size });
    return h(DeleteAllDataDialog, { state: view.hook, isDemo: props.isDemo });
  }
  const { rerender } = render(h(Harness, options));
  view.rerender = (props) => rerender(h(Harness, { ...options, ...props }));
  return view;
}

const open = (view) => act(() => view.hook.openDeleteAll());
const box = (name) => screen.getByRole('checkbox', { name: BOXES[name] });
const tick = (...names) => names.forEach((name) => fireEvent.click(box(name)));
const ticked = () => Object.keys(BOXES).filter((name) => box(name).checked);
const word = () => document.querySelector('input[name="confirmDeleteAll"]');
const type = (text) => fireEvent.change(word(), { target: { value: text } });
const submitButton = () => document.querySelector('button[type="submit"]');
const status = () => document.querySelector('form [role="status"]').textContent;
const pressEnter = () => act(async () => void fireEvent.submit(document.querySelector('form')));
const press = () => act(async () => void fireEvent.click(submitButton()));

const UNTOUCHED = { list: 2, open: 'a', versions: 1 };
const EMPTIED = { list: 0, open: null, versions: 0 };

for (const { parts, button, message } of COMBINATIONS) {
  test(`ticking ${parts.join(', ')} deletes exactly that`, async () => {
    serve();
    const view = setup();
    open(view);
    tick(...parts);
    type('DELETE');
    assert.equal(submitButton().textContent.trim(), button);
    await press();

    assert.deepEqual(requests, [{ parts: parts.join(','), confirm: 'delete-chosen-data' }]);
    assert.deepEqual(view.notes, [message]);
    const recipes = parts.includes('recipes');
    assert.deepEqual(view.recipes(), recipes ? EMPTIED : UNTOUCHED);
    assert.deepEqual(view.events, recipes ? ['onDeleted'] : []);
    for (const [name, { calls }] of Object.entries(view.documents)) {
      assert.deepEqual(calls, parts.includes(name) ? ['hold', 'clear'] : [], name);
    }
    assert.equal(screen.queryByRole('dialog') === null, true, 'the dialog closes');
  });
}

test('with nothing ticked nothing is sent, not even with Enter, and the dialog says why', async () => {
  serve();
  const view = setup();
  open(view);
  assert.deepEqual(ticked(), []);
  assert.equal(status(), '');
  type('DELETE');
  assert.equal(submitButton().disabled, true);
  assert.equal(submitButton().textContent.trim(), 'Delete');
  assert.equal(status(), 'Choose what to delete first.');
  await pressEnter();
  assert.deepEqual(requests, []);
  assert.deepEqual(view.recipes(), UNTOUCHED);
});

test('the hook refuses an empty choice from any caller, and never falls back on the recipes', async () => {
  serve();
  const view = setup();
  await act(() => view.hook.handleDeleteAll('DELETE', []));
  await act(() => view.hook.handleDeleteAll('DELETE'));
  await act(() => view.hook.handleDeleteAll('delete', ['recipes']));
  assert.deepEqual(requests, []);
  assert.deepEqual(view.notes, []);
  assert.deepEqual(view.recipes(), UNTOUCHED);
  assert.equal(view.hook.deleteAllError, null, 'refused by the hook, not started and then failed');
});

test('the API client sends no request without a valid choice, in either storage', async () => {
  serve();
  for (const parts of [[], ['everything'], ['recipes', 'mealPlan&x=1']]) {
    assert.throws(() => deleteAllMyDataRequest('https://api', parts), /Choose what to delete/);
    await assert.rejects(deleteAllMyData('cosmos', parts));
    await assert.rejects(deleteAllMyData('browser-local', parts));
  }
  await assert.rejects(deleteAllMyData('cosmos'));
  await assert.rejects(deleteAllMyData('browser-local'));
  assert.deepEqual(requests, []);
  assert.ok((await loadRecipes('browser-local')).recipes.length > 0);
  const { url } = deleteAllMyDataRequest('https://api', ['shoppingList', 'recipes', 'recipes']);
  assert.equal(url, 'https://api/api/me/data?parts=recipes,shoppingList', 'each part once');
});

test('Everything ticks and clears all three, and is mixed when only some are ticked', () => {
  open(setup());
  const mixed = () => box('everything').indeterminate;
  tick('mealPlan');
  assert.deepEqual([ticked(), mixed()], [['mealPlan'], true]);
  tick('everything');
  assert.deepEqual([ticked(), mixed()], [Object.keys(BOXES), false]);
  tick('recipes');
  assert.deepEqual([ticked(), mixed()], [['mealPlan', 'shoppingList'], true]);
  tick('recipes');
  assert.deepEqual([ticked(), mixed()], [Object.keys(BOXES), false]);
  tick('everything');
  assert.deepEqual([ticked(), mixed()], [[], false]);
});

test('changing the choice keeps the typed word; opening again starts with nothing ticked or typed', () => {
  const view = setup();
  open(view);
  assert.equal(document.activeElement.name, 'deleteEverything', 'focus opens on Everything');
  type('DELETE');
  tick('recipes', 'shoppingList');
  assert.equal(word().value, 'DELETE');
  fireEvent.keyDown(window, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog') === null, true);
  open(view);
  assert.deepEqual([ticked(), word().value], [[], '']);
});

test('the counts are shown when known, zero included, and left out while loading or after a failed load', () => {
  const view = setup({ mealPlan: { value: EMPTY.mealPlan }, shoppingList: { status: 'failed' } });
  open(view);
  const names = () => [...document.querySelectorAll('label:has([type="checkbox"])')].map((l) => l.textContent.trim());
  assert.deepEqual(names(), ['Everything', 'Recipes (2)', 'Meal plan (0)', 'Shopping list']);
  assert.equal(box('mealPlan').disabled, false);
  view.rerender({ recipeCount: null });
  assert.equal(names()[1], 'Recipes');
  // Opening reads what was not read yet, so that there is a count to show.
  assert.deepEqual([view.documents.mealPlan.calls, view.documents.shoppingList.calls], [[], ['reload']]);
});

const SAVES = 'Waiting for saves to finish…';
const WAITS = {
  'a recipe save': { options: { writesInFlight: true }, part: 'recipes', says: SAVES },
  'the recipe list loading': {
    options: { listLoading: true },
    part: 'recipes',
    says: 'Waiting for your recipes to load…',
  },
  'a meal plan save': { options: { mealPlan: { saving: true } }, part: 'mealPlan', says: SAVES },
  'a shopping list save': { options: { shoppingList: { saving: true } }, part: 'shoppingList', says: SAVES },
};
for (const [name, { options, part, says }] of Object.entries(WAITS)) {
  test(`${name} holds back only a delete of that part`, async () => {
    serve();
    const view = setup(options);
    open(view);
    type('DELETE');
    tick(part);
    assert.equal(submitButton().disabled, true);
    assert.equal(status(), says);
    await pressEnter();
    await act(() => view.hook.handleDeleteAll('DELETE', [part]));
    assert.deepEqual(requests, []);

    const others = ['recipes', 'mealPlan', 'shoppingList'].filter((p) => p !== part);
    tick(part, ...others);
    assert.equal(status(), '');
    await press();
    assert.deepEqual(requests.map((r) => r.parts), [others.join(',')]);
  });
}

test('a recipe write left from an earlier session of the same user holds back only the recipes', async () => {
  serve();
  setCurrentSession({ userId: 'alice', provider: 'entra-external-id', storage: 'cosmos' });
  let finish;
  const late = trackWrite('alice', () => new Promise((resolve) => (finish = resolve)));
  const view = setup();
  await act(() => view.hook.handleDeleteAll('DELETE', ['recipes', 'mealPlan']));
  assert.deepEqual(requests, []);
  await act(() => view.hook.handleDeleteAll('DELETE', ['mealPlan']));
  assert.deepEqual(requests.map((r) => r.parts), ['mealPlan']);
  await act(async () => {
    finish();
    await late;
  });
});

test('a save that failed does not keep its list from being deleted', async () => {
  serve();
  const view = setup({ shoppingList: { saving: true, problem: 'Your last changes are not saved.' } });
  open(view);
  tick('shoppingList');
  type('DELETE');
  await press();
  assert.deepEqual(requests.map((r) => r.parts), ['shoppingList']);
});

test('a failure keeps the choice and the word, reloads only the chosen parts, and a second press finishes', async () => {
  let fail = true;
  serve((parts) => (fail ? json(500, { error: 'Stopped part-way.' }) : deleted(parts, 1)));
  const view = setup();
  open(view);
  tick('recipes', 'mealPlan');
  type('DELETE');
  await press();

  assert.equal(screen.getByRole('alert').textContent, 'Stopped part-way.');
  assert.equal(status(), 'Some of what you chose may already be deleted. Press the button again to finish.');
  assert.deepEqual([ticked(), word().value], [['recipes', 'mealPlan'], 'DELETE']);
  assert.deepEqual(view.events, ['reload recipes']);
  assert.deepEqual(view.documents.mealPlan.calls, ['hold', 'release']);
  assert.deepEqual(view.documents.shoppingList.calls, []);
  assert.deepEqual(view.recipes(), UNTOUCHED);

  fail = false;
  await press();
  assert.deepEqual(requests.map((r) => r.parts), ['recipes,mealPlan', 'recipes,mealPlan']);
  assert.deepEqual(view.notes, ['Deleted all your recipes and your meal plan'], 'the count is not the whole run');
  assert.deepEqual(view.recipes(), EMPTIED);
});

for (const [what, answered] of Object.entries({
  'lacks a chosen part': ['shoppingList'],
  'names a part that was not chosen': ['recipes', 'mealPlan', 'shoppingList'],
  'names another part instead': ['recipes', 'shoppingList'],
  'names one part twice': ['shoppingList', 'shoppingList'],
  'names no parts': undefined,
  'is not a list': 'mealPlan,shoppingList',
})) {
  test(`an answer that ${what} is a failure, and nothing is emptied on screen`, async () => {
    serve(() => deleted(answered));
    const view = setup();
    open(view);
    tick('mealPlan', 'shoppingList');
    type('DELETE');
    await press();
    assert.match(screen.getByRole('alert').textContent, /did not confirm what was deleted/);
    assert.deepEqual(view.notes, []);
    assert.deepEqual(view.recipes(), UNTOUCHED);
    for (const { calls } of Object.values(view.documents)) assert.deepEqual(calls, ['hold', 'release']);
  });
}

test('a failed delete of only the list leaves the recipes alone, and their next count whole', async () => {
  let fail = true;
  serve((parts) => (fail ? json(500, { error: 'No.' }) : deleted(parts)));
  const view = setup();
  open(view);
  tick('shoppingList');
  type('DELETE');
  await press();
  assert.deepEqual(view.events, []);
  assert.deepEqual(view.documents.shoppingList.calls, ['hold', 'release']);
  fail = false;
  tick('recipes');
  await press();
  assert.deepEqual(view.notes, ['Deleted 2 recipes and your shopping list']);
});

test('deleting only the list does not make a part-way recipe delete look whole', async () => {
  let fail = true;
  serve((parts) => (fail ? json(500, { error: 'No.' }) : deleted(parts, 1)));
  const view = setup();
  await act(() => view.hook.handleDeleteAll('DELETE', ['recipes']));
  fail = false;
  await act(() => view.hook.handleDeleteAll('DELETE', ['shoppingList']));
  await act(() => view.hook.handleDeleteAll('DELETE', ['recipes']));
  assert.deepEqual(view.notes, ['Deleted your shopping list', 'Deleted all your recipes']);
});

test('while it deletes, nothing in the dialog can be changed and it does not close', async () => {
  let answer;
  serve(() => new Promise((resolve) => (answer = resolve)));
  const view = setup();
  open(view);
  tick('everything');
  type('DELETE');
  await press();
  assert.equal(submitButton().textContent.trim(), 'Deleting…');
  assert.equal(document.querySelector('fieldset').disabled, true);
  const buttons = [...document.querySelectorAll('[role="dialog"] button')];
  assert.deepEqual([word(), ...buttons].map((el) => el.disabled), [true, true, true, true]);
  await pressEnter();
  fireEvent.keyDown(window, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog') === null, false);
  assert.equal(requests.length, 1);
  await act(async () => answer(deleted(['recipes', 'mealPlan', 'shoppingList'])));
  assert.equal(screen.queryByRole('dialog') === null, true);
});

test('focus stays in the dialog while it deletes, and is on the button to try again after a failure', async () => {
  let answer;
  serve(() => new Promise((resolve) => (answer = resolve)));
  const view = setup();
  open(view);
  tick('shoppingList');
  type('DELETE');
  submitButton().focus();
  await press();
  // The panel, not the button: a real browser takes the focus from a disabled button, happy-dom does not.
  const onPanel = () => document.activeElement === document.querySelector('.modal-panel');
  assert.equal(onPanel(), true, 'while it deletes');
  await act(async () => answer(json(500, { error: 'No.' })));
  assert.ok(screen.getByRole('alert'));
  assert.equal(document.activeElement === submitButton(), true, 'after the failure');
  // The error is beside that button: after every checkbox and the text box.
  const follows = word().compareDocumentPosition(screen.getByRole('alert')) & Node.DOCUMENT_POSITION_FOLLOWING;
  assert.notEqual(follows, 0);
});

test('after a failed recipe delete, focus waits until the button can be pressed, and leaves a user who moved on alone', () => {
  const dialog = (props) => h(DeleteAllDataModal, { busy: false, errorMessage: null, onConfirm() {}, onClose() {}, ...props });
  for (const movedOn of [false, true]) {
    const { rerender, unmount } = render(dialog());
    tick('recipes');
    type('DELETE');
    rerender(dialog({ busy: true }));
    rerender(dialog({ errorMessage: 'No.', waitingForLoad: true }));
    const panel = document.querySelector('.modal-panel');
    assert.equal(submitButton().disabled, true);
    assert.equal(document.activeElement === panel, true, 'the button cannot take focus yet');
    if (movedOn) word().focus();
    rerender(dialog({ errorMessage: 'No.' }));
    assert.equal(document.activeElement === (movedOn ? word() : submitButton()), true, `moved on: ${movedOn}`);
    if (!movedOn) {
      // Once only: the button that is ready again later does not take the focus a second time.
      panel.focus();
      rerender(dialog({ errorMessage: 'No.', waitingForLoad: true }));
      rerender(dialog({ errorMessage: 'No.' }));
      assert.equal(document.activeElement === panel, true, 'once');
    }
    unmount();
  }
});

test('the delete button takes no focus before a delete was tried', () => {
  render(h(DeleteAllDataModal, { busy: false, errorMessage: null, onConfirm() {}, onClose() {} }));
  const panel = document.querySelector('.modal-panel');
  panel.focus();
  tick('recipes');
  type('DELETE');
  assert.equal(submitButton().disabled, false);
  assert.equal(document.activeElement === panel, true);
});

test('Tab cannot leave the dialog while it deletes', async (t) => {
  // happy-dom lays nothing out, and the dialog leaves out what has no box.
  t.mock.method(HTMLElement.prototype, 'getClientRects', () => [{}]);
  // Its :disabled sees only a control's own attribute. In a browser, a disabled fieldset counts too.
  const { matches } = HTMLInputElement.prototype;
  t.mock.method(HTMLInputElement.prototype, 'matches', function (selector) {
    return matches.call(this, selector) || (selector === ':disabled' && this.closest('fieldset[disabled]') !== null);
  });
  let answer;
  serve(() => new Promise((resolve) => (answer = resolve)));
  const view = setup();
  open(view);
  tick('shoppingList');
  type('DELETE');
  await press();
  // The checkboxes are disabled by their fieldset only, with no `disabled` of their own.
  assert.equal(document.querySelectorAll('fieldset:disabled input:not([disabled])').length > 0, true);
  const panel = document.querySelector('.modal-panel');
  for (const shiftKey of [false, true, false]) {
    // False when the dialog keeps the key from the browser, which would move the focus on.
    assert.equal(fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey }), false, `shift: ${shiftKey}`);
    assert.equal(document.activeElement === panel, true);
  }
  await act(async () => answer(json(500, { error: 'No.' })));
  // The delete button is the last control again, so the dialog takes Tab from it to the first one.
  fireEvent.keyDown(document.activeElement, { key: 'Tab' });
  assert.equal(document.activeElement === screen.getByRole('button', { name: /^Close/ }), true, 'usable again');
});

test('without its document, a part is refused instead of deleted behind the screen', async () => {
  serve();
  const view = setup({ documents: undefined });
  open(view);
  tick('shoppingList');
  type('DELETE');
  await press();
  assert.deepEqual(requests, []);
  assert.ok(screen.getByRole('alert'));
});

for (const outcome of ['succeeds', 'fails']) {
  test(`a delete that ${outcome} after the session changed touches nothing of the next user`, async () => {
    const signIn = (userId) => setCurrentSession({ userId, provider: 'entra-external-id', storage: 'cosmos' });
    let answer;
    serve(() => new Promise((resolve) => (answer = resolve)));
    // Every read gives the list of whoever is signed in; the reads are what a reload would add to.
    const reads = [];
    let user = 'alice';
    restores.push(
      replaceKitchenDependenciesForTests({
        getToken: async () => 'token',
        retry: {
          fetch: async (url) => {
            reads.push(user);
            const item = { ...LIST.items[0], item: `${user}'s leek` };
            return json(200, /shopping/.test(url) ? { items: [item] } : PLAN, { ETag: '"1"' });
          },
        },
      })
    );
    let current;
    const events = [];
    function TwoUsers({ userId }) {
      const auth = {
        session: { userId, provider: 'entra-external-id', storage: 'cosmos' },
        captureSession: () => () => user === userId,
        expireSession: () => events.push('expired'),
      };
      const documents = { mealPlan: useMealPlan(auth, true), shoppingList: useShoppingList(auth, true) };
      const deleteAll = useDeleteAllData({
        storageMode: 'cosmos',
        captureSession: auth.captureSession,
        notify: (m) => events.push(m),
        setRecipes: () => events.push('recipes'),
        setSelectedRecipe: () => events.push('open recipe'),
        versions: new RecipeVersions(),
        reloadRecipes: () => events.push('reload recipes'),
        onDeleted: () => events.push('onDeleted'),
        writesInFlight: false,
        documents,
      });
      current = { documents, deleteAll };
      return null;
    }
    signIn('alice');
    const { rerender } = render(h(TwoUsers, { userId: 'alice' }));
    await waitFor(() => assert.equal(current.documents.shoppingList.status, 'ready'));
    act(() => current.deleteAll.openDeleteAll());
    let done;
    await act(async () => {
      done = current.deleteAll.handleDeleteAll('DELETE', ['recipes', 'mealPlan', 'shoppingList']);
    });
    assert.equal(requests.length, 1);

    user = 'bob';
    signIn('bob');
    rerender(h(TwoUsers, { userId: 'bob' }));
    // As App.tsx's clean-up does at the end of a session; then the next person opens the dialog.
    act(() => current.deleteAll.closeDeleteAll());
    await waitFor(() => assert.equal(current.documents.shoppingList.status, 'ready'));
    act(() => current.deleteAll.openDeleteAll());
    const readsBefore = reads.length;
    await act(async () => {
      const all = ['recipes', 'mealPlan', 'shoppingList'];
      answer(outcome === 'succeeds' ? deleted(all) : json(400, { error: 'Alice only' }));
      await done;
    });
    assert.deepEqual(events, []);
    assert.equal(current.documents.shoppingList.value.items[0].item, "bob's leek");
    assert.equal(current.documents.mealPlan.value.entries.length, 1);
    assert.equal(reads.length, readsBefore);
    assert.equal(current.deleteAll.deleteAllError, null);
    assert.equal(current.deleteAll.showDeleteAll, true, "the next person's dialog stays open");
  });
}

const DEMO_KEYS = {
  recipes: 'recipe-vault.recipes.v3.demo-user',
  mealPlan: 'recipe-vault.meal-plan.v1.demo-user',
  shoppingList: 'recipe-vault.shopping-list.v1.demo-user',
};
function fillDemo() {
  localStorage.setItem(DEMO_KEYS.recipes, JSON.stringify([{ title: 'One' }, { title: 'Two' }]));
  localStorage.setItem(DEMO_KEYS.mealPlan, JSON.stringify(PLAN));
  localStorage.setItem(DEMO_KEYS.shoppingList, JSON.stringify(LIST));
}

for (const { parts } of COMBINATIONS) {
  test(`the demo deletes only ${parts.join(', ')} from local storage`, async () => {
    setCurrentSession({ userId: 'demo-user', provider: 'local-preview', storage: 'browser-local' });
    fillDemo();
    const before = { ...localStorage };
    localStorage.setItem('recipe-vault.shopping-list.v1.someone-else', JSON.stringify(LIST));
    await deleteAllMyData('browser-local', parts);
    const deleted = { recipes: '[]', mealPlan: null, shoppingList: null };
    for (const [part, key] of Object.entries(DEMO_KEYS)) {
      assert.equal(localStorage.getItem(key), parts.includes(part) ? deleted[part] : before[key], part);
    }
    assert.notEqual(localStorage.getItem('recipe-vault.shopping-list.v1.someone-else'), null);
    if (parts.includes('recipes')) assert.deepEqual((await loadRecipes('browser-local')).recipes, []);
  });
}

test('the words: the demo never mentions an account or shared links; signed in, both are explained', () => {
  const view = setup({ isDemo: true });
  open(view);
  const dialog = () => screen.getByRole('dialog');
  const help = () => box('recipes').parentElement.nextElementSibling.textContent;
  assert.doesNotMatch(dialog().textContent, /account|sign-in|shared|link/i);
  assert.equal(document.getElementById('delete-all-title').textContent, 'Delete my demo data');
  assert.ok(screen.getByRole('button', { name: 'Close delete my demo data' }));
  assert.equal(
    document.getElementById(dialog().getAttribute('aria-describedby')).textContent,
    'What you choose is deleted from this browser permanently. This cannot be undone. Export first if you may ' +
      'want your recipes back. The export has your recipes and photos, not the meal plan or shopping list.'
  );
  assert.equal(
    help(),
    'Every demo recipe, including the samples. If you keep the meal plan or shopping list, it still shows the recipe names.'
  );

  view.rerender({ isDemo: false });
  assert.equal(document.getElementById('delete-all-title').textContent, 'Delete my data');
  assert.ok(screen.getByRole('button', { name: 'Close delete my data' }));
  assert.equal(
    document.getElementById(dialog().getAttribute('aria-describedby')).textContent,
    'What you choose is deleted permanently. This cannot be undone. Export first if you may want your recipes ' +
      'back. The export has your recipes and photos, not the meal plan or shopping list. Your sign-in account is not deleted.'
  );
  assert.equal(
    help(),
    'Every recipe, including the samples. Links you have shared stop working. If you keep your meal plan or shopping list, it ' +
      'still shows the recipe names.'
  );
  for (const input of document.querySelectorAll('fieldset input')) {
    assert.ok(document.getElementById(input.getAttribute('aria-describedby')).textContent, input.name);
  }
});

test('in the app itself, the demo deletes the chosen list and keeps the recipes and the plan', async () => {
  fillDemo();
  globalThis.fetch = async (url) => assert.fail(`the demo sent a request to ${url}`);
  restores.push(replaceMsalClientForTests((config) => ({ ...fakeMsal({}).create(config), getAllAccounts: () => [] })));
  window.history.replaceState(null, '', '/?demo');
  render(h(App));
  await screen.findByText('Two');
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  fireEvent.click(screen.getByRole('button', { name: /^Delete .*Demo.*…$/ }));
  await waitFor(() => assert.ok(screen.getByRole('checkbox', { name: 'Shopping list (1)' })));
  assert.ok(screen.getByRole('checkbox', { name: 'Recipes (2)' }));
  assert.ok(screen.getByRole('checkbox', { name: 'Meal plan (1)' }));
  tick('shoppingList');
  type('DELETE');
  await press();
  await waitFor(() => assert.equal(screen.queryByRole('dialog') === null, true));
  await wait(0);
  assert.equal(localStorage.getItem(DEMO_KEYS.shoppingList), null);
  assert.deepEqual(JSON.parse(localStorage.getItem(DEMO_KEYS.mealPlan)), PLAN);
  assert.equal(JSON.parse(localStorage.getItem(DEMO_KEYS.recipes)).length, 2);
  assert.ok(screen.getByText('Two'));
});
