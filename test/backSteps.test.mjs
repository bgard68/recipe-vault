// The browser's Back in the real App, in the demo (no API): what it closes, and that the history
// keeps one entry per open step. happy-dom changes entry at once and sends a popstate; that a real
// browser does it later is covered by e2e/backButton.spec.ts and by the "later" tests below.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h, StrictMode } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { App } from '../src/App.tsx';
import { DeleteAllDataModal } from '../src/components/DeleteAllDataDialog.tsx';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { RestoreSamplesModal } from '../src/components/RestoreSamplesModal.tsx';
import { SaveConflictDialog } from '../src/components/SaveConflictDialog.tsx';
import { SecurityModal } from '../src/components/SecurityModal.tsx';
import { ShareRecipeDialog } from '../src/components/ShareRecipeDialog.tsx';
import { addBackStep as addStep, startBackSteps } from '../src/utils/backSteps.ts';

const noop = () => {};
const RECIPE = {
  id: 'r1',
  userId: 'u',
  title: 'Private Pie',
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
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const originalFetch = globalThis.fetch;
const originalScrollTo = window.scrollTo;
const originalGo = window.history.go;
let stop = null;
let removals = [];

/** Steps without a component, removed after the test. */
function addBackStep(close) {
  const removeStep = addStep(close);
  removals.push(removeStep);
  return removeStep;
}

beforeEach(() => {
  // As a new visit: an entry of its own, which this module has not marked.
  window.history.pushState(null, '', '/');
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  window.scrollTo = noop;
  globalThis.fetch = async () => {
    throw new TypeError('no API here');
  };
});
afterEach(async () => {
  cleanup();
  stop?.();
  stop = null;
  for (const removeStep of removals) removeStep();
  removals = [];
  // The clean-ups above settle in a microtask, which must not run in the next test.
  await flush();
  window.history.go = originalGo;
  window.scrollTo = originalScrollTo;
  globalThis.fetch = originalFetch;
  sessionStorage.clear();
  localStorage.clear();
});

const flush = () => act(async () => {});
const depth = () => window.history.state?.backSteps ?? null;
const back = (count = 1) => act(async () => window.history.go(-count));
const dialogs = () => screen.queryAllByRole('dialog').length + screen.queryAllByRole('alertdialog').length;

function start() {
  stop = startBackSteps();
}

async function openApp() {
  render(h(StrictMode, null, h(App)));
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'New Recipe' }).disabled, false));
  await flush();
}

const view = (name) => [...document.querySelectorAll('nav[aria-label="Views"] button')].find((b) => b.textContent === name);

test('Back closes the form, then the view, and each has one history entry with nothing but a number', async () => {
  await openApp();
  const before = window.history.length;
  assert.deepEqual(window.history.state, { backSteps: 0 });
  fireEvent.click(view('Shopping list'));
  await flush();
  fireEvent.click(view('Meal plan'));
  await flush();
  assert.equal(depth(), 1, 'from one view to another is not a step');
  fireEvent.click(screen.getByRole('button', { name: 'New Recipe' }));
  await flush();
  assert.deepEqual(window.history.state, { backSteps: 2 });
  assert.equal(window.history.length, before + 2, 'one entry each, also in StrictMode');
  assert.equal(window.location.href, 'http://localhost/');

  await back();
  assert.equal(dialogs(), 0);
  assert.equal(document.querySelector('main').getAttribute('aria-label'), 'Meal plan');
  await back();
  assert.equal(document.querySelector('main').getAttribute('aria-label'), 'Recipes');
  assert.equal(depth(), 0);
});

test('a window closed with Escape takes its history entry with it', async () => {
  await openApp();
  for (let i = 0; i < 2; i += 1) {
    fireEvent.click(screen.getByRole('button', { name: 'New Recipe' }));
    await flush();
    assert.equal(depth(), 1);
    fireEvent.keyDown(window, { key: 'Escape' });
    await flush();
    assert.equal(dialogs(), 0);
    assert.equal(depth(), 0);
  }
});

test('signing out with a view and a window open goes back to the first entry', async () => {
  await openApp();
  fireEvent.click(view('Meal plan'));
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  await flush();
  assert.equal(depth(), 2);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open Local Kitchen Preview' })));
  await flush();
  assert.equal(depth(), 0);
});

test('a form with unsaved text asks on Back; no keeps the text and its history entry', async () => {
  start();
  let closed = 0;
  let answer = false;
  const asked = [];
  const originalConfirm = window.confirm;
  window.confirm = (question) => {
    asked.push(question);
    return answer;
  };
  try {
    render(h(RecipeFormModal, { initial: null, saving: false, onCancel: () => (closed += 1), onSubmit: async () => {} }));
    await flush();
    const title = document.querySelector('input[name="title"]');
    fireEvent.change(title, { target: { value: 'Half a recipe' } });
    await back();
    await back();
    assert.deepEqual(asked, Array(2).fill('Discard your changes to this recipe?'));
    assert.equal(closed, 0);
    assert.equal(title.value, 'Half a recipe');
    assert.equal(depth(), 1);
    answer = true;
    await back();
    assert.equal(closed, 1);
    assert.equal(depth(), 0);
  } finally {
    window.confirm = originalConfirm;
  }
});

for (const [name, Dialog, props, closeProp] of [
  ['the recipe form', RecipeFormModal, { initial: null, saving: true, onSubmit: async () => {} }, 'onCancel'],
  ['delete my data', DeleteAllDataModal, { busy: true, errorMessage: null, onConfirm: noop }, 'onClose'],
  ['restore samples', RestoreSamplesModal, { busy: true, errorMessage: null, onRestore: noop }, 'onClose'],
  ['the save conflict', SaveConflictDialog, { recipeTitle: 'Pie', busy: true, onLoadTheirs: noop, onKeepMine: noop }, 'onDismiss'],
]) {
  const busyProp = 'saving' in props ? 'saving' : 'busy';
  test(`Back leaves ${name} open while it is busy, and closes it afterwards`, async () => {
    start();
    let closed = 0;
    const all = { ...props, [closeProp]: () => (closed += 1) };
    const { rerender } = render(h(Dialog, all));
    await flush();
    await back();
    assert.equal(closed, 0);
    assert.equal(depth(), 1, 'it has its entry back');
    rerender(h(Dialog, { ...all, [busyProp]: false }));
    await back();
    assert.equal(closed, 1);
  });
}

test('Back leaves a recipe open while it is being deleted, and closes it when that failed', async () => {
  start();
  let closed = 0;
  let endDelete;
  const onDelete = () => new Promise((resolve) => (endDelete = resolve));
  render(
    h(RecipeDetailModal, {
      recipe: RECIPE,
      onClose: () => (closed += 1),
      onEdit: noop,
      onDuplicate: noop,
      onDelete,
      onToggleFavorite: noop,
      onRate: noop,
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete Recipe' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
  await flush();
  await back();
  assert.equal(closed, 0);
  assert.equal(depth(), 1);
  await act(async () => endDelete());
  await back();
  assert.equal(closed, 1);
});

const SESSION = {
  userId: 'one',
  email: 'one@example.test',
  displayName: 'One',
  provider: 'entra-external-id',
  storage: 'cosmos',
  tokenExpiresAt: null,
};
const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

for (const [name, Dialog, props, presses, method, reply] of [
  [
    'the account window open while it stops every link',
    SecurityModal,
    { session: SESSION, onRefreshToken: async () => null, onSessionUpdated: noop, onSignOut: noop, onDeleteAllData: noop },
    ['Stop All Sharing…', 'Stop All Links'],
    'DELETE',
    () => new Response(null, { status: 204 }),
  ],
  ['the share window open while it makes a link', ShareRecipeDialog, { recipe: RECIPE }, ['Create a link'], 'POST', () => json({ token: 'A'.repeat(43) })],
]) {
  test(`Back leaves ${name}, and closes it afterwards`, async () => {
    setCurrentSession(SESSION);
    let finish;
    const mayAnswer = new Promise((resolve) => (finish = resolve));
    globalThis.fetch = async (_url, init) => {
      if (init.method !== method) return json({ shared: false });
      await mayAnswer;
      return reply();
    };
    start();
    let closed = 0;
    render(h(Dialog, { ...props, onClose: () => (closed += 1) }));
    for (const press of presses) fireEvent.click(await screen.findByRole('button', { name: press }));
    await flush();
    await back();
    assert.equal(closed, 0);
    assert.equal(depth(), 1);
    await act(async () => finish());
    await waitFor(() => assert.match(document.body.textContent, /All sharing is stopped|Sharing is on/));
    await back();
    assert.equal(closed, 1);
    setCurrentSession(null);
  });
}

/** Steps without React, on a history whose go() is carried out only when the test says so. */
async function laterHistory() {
  start();
  await flush();
  const waiting = [];
  window.history.go = (delta) => waiting.push(delta);
  return {
    waiting,
    arrive: async () => {
      originalGo.call(window.history, waiting.shift());
      await flush();
    },
    userGoes: async (delta) => {
      originalGo.call(window.history, delta);
      await flush();
    },
  };
}

test('several entries gone back at once close as many steps, down to one that stays open', async () => {
  const { waiting, arrive, userGoes } = await laterHistory();
  const closed = [];
  const step = (name, closes = true) => addBackStep(() => (closed.push(name), closes));
  step('form', false);
  step('dialog');
  step('menu');
  await flush();
  assert.equal(depth(), 3);
  await userGoes(-3);
  assert.deepEqual(closed, ['menu', 'dialog', 'form']);
  assert.deepEqual(waiting, [1]);
  await arrive();
  assert.equal(depth(), 1);
});

test('a window opened while the entry of the last one is being left gets an entry of its own', async () => {
  const { waiting, arrive, userGoes } = await laterHistory();
  const closeFirst = addBackStep(() => true);
  await flush();
  closeFirst();
  await flush();
  assert.deepEqual(waiting, [-1]);
  let closed = 0;
  addBackStep(() => Boolean((closed += 1)));
  await flush();
  assert.equal(depth(), 1, 'nothing is added before the browser has arrived');
  await arrive();
  assert.equal(closed, 0, 'the arrival is not taken for a Back');
  assert.equal(depth(), 1);
  await userGoes(-1);
  assert.equal(closed, 1);
});

test('a second Back that would leave the app, answered with stay, does not end the history steps', async () => {
  const { waiting, arrive, userGoes } = await laterHistory();
  addBackStep(() => false);
  await flush();
  await userGoes(-1);
  assert.deepEqual(waiting, [1]);
  // The second Back takes the place of that way up, which never arrives. The browser asks, and the
  // user stays.
  waiting.length = 0;
  window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  let closed = 0;
  addBackStep(() => Boolean((closed += 1)));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  assert.deepEqual(waiting, [1], 'the way up is taken again');
  await arrive();
  assert.equal(depth(), 2, 'both windows have their entry');
  await userGoes(-1);
  assert.equal(closed, 1);
});

test('one window in the place of another changes no history', async () => {
  const { waiting } = await laterHistory();
  const closeFirst = addBackStep(() => true);
  await flush();
  assert.equal(depth(), 1);
  const length = window.history.length;
  closeFirst();
  const closeSecond = addBackStep(() => true);
  await flush();
  assert.deepEqual(waiting, []);
  assert.equal(window.history.length, length);
  closeSecond();
});

test('Forward to an entry whose window is gone, or a reload on one, goes back from it', async () => {
  const { waiting, arrive, userGoes } = await laterHistory();
  addBackStep(() => true);
  await flush();
  await userGoes(-1);
  await userGoes(1);
  assert.deepEqual(waiting, [-1]);
  await arrive();
  assert.equal(depth(), 0);

  stop();
  window.history.pushState({ backSteps: 1 }, '');
  start();
  await flush();
  assert.deepEqual(waiting, [-1]);
  await arrive();
  assert.equal(depth(), 0);
});

test('an address changed with a window open stays changed when the window closes', async () => {
  window.history.replaceState(null, '', '/?demo');
  const { arrive } = await laterHistory();
  const close = addBackStep(() => true);
  await flush();
  // What leaving the demo does (authDemo.ts).
  window.history.replaceState(window.history.state, '', '/');
  close();
  await flush();
  await arrive();
  assert.equal(window.location.href, 'http://localhost/');
  assert.equal(depth(), 0);
});

test('text put after # in the address closes nothing, and never comes back into it', async () => {
  const { userGoes } = await laterHistory();
  let closed = 0;
  addBackStep(() => Boolean((closed += 1)));
  await flush();
  // The browser adds an entry without a state, sends a popstate, and main.tsx cleans the address.
  window.history.pushState(null, '', '/#share=token');
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  assert.equal(closed, 0);
  assert.equal(window.location.hash, '#share=token', 'main.tsx has yet to read it');
  window.history.replaceState(window.history.state, '', '/');
  addBackStep(() => true);
  await flush();
  assert.equal(depth(), 2);
  await userGoes(-1);
  assert.equal(closed, 0, 'only the question about the link closed');
  await userGoes(-1);
  assert.equal(closed, 1);
  assert.equal(window.location.href, 'http://localhost/');
});

for (const state of ['text', { backSteps: -1 }, { backSteps: 1.5 }, { backSteps: '3' }, { other: 1 }]) {
  test(`an entry with ${JSON.stringify(state)} as its state counts as the first one`, async () => {
    window.history.replaceState(state, '');
    const { waiting } = await laterHistory();
    assert.deepEqual(waiting, []);
    assert.deepEqual(window.history.state, { backSteps: 0 });
  });
}
