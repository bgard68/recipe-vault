// The public recipes on screen: when the list is asked for, how the demo's list takes them in, whose photo a
// copy shows, and who sees the owner's screens.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { App } from '../src/App.tsx';
import { replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { forgetPublicRecipesForTests, reloadPublicRecipes } from '../src/api/publicRecipesStore.ts';
import {
  localDeleteRecipe,
  localFollowPublicRecipes,
  localLoadRecipes,
  localUpdateRecipe,
} from '../src/api/recipesLocal.ts';
import { RecipeCard } from '../src/components/RecipeCard.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { useCanPublish } from '../src/hooks/useCanPublish.ts';
import { usePublicRecipes } from '../src/hooks/usePublicRecipes.ts';
import { fakeMsal } from './support/fakeMsal.mjs';

// The photos are only named here, never fetched.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
// Only how long a failure takes: a busy computer must not make one.
configure({ asyncUtilTimeout: 20_000 });

const A = 'seed-pub-aaaaaaaaaaaaaaaa';
const B = 'seed-pub-bbbbbbbbbbbbbbbb';
const HASH ='cccccccccccccccc';
const DEMO = { userId: 'demo-user', provider: 'local-preview', storage: 'browser-local' };
const ACCOUNT = { userId: 'u1', provider: 'entra-external-id', storage: 'cosmos' };
const always = () => () => true;
const noop = () => undefined;
const offer = (more) => ({ id: A, inDemo: true, title: 'Pie', tags: [], ingredients: [], steps: [], ...more });
/** The same as the app has it once it has read it. */
const full = {
  ...offer(),
  description: '',
  category: 'Dinner',
  difficulty: 'Medium',
  prepTime: 10,
  cookTime: 20,
  servings: 4,
  notes: '',
};
const realNow = Date.now;
/** Date.now, which says which of two lists was read later. */
let clock;

const realFetch = globalThis.fetch;
const realError = console.error;
const realObserver = globalThis.IntersectionObserver;
let sent;
let offered;
let answer;
let comeNear;
let restoreMsal;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  localStorage.clear();
  setCurrentSession(DEMO); // Whose list localLoadRecipes reads.
  forgetPublicRecipesForTests();
  sent = [];
  offered = [offer({ photo: HASH })];
  answer = () => json({ recipes: offered });
  clock = 1000;
  Date.now = () => clock;
  console.error = noop; // Failures are logged by design.
  globalThis.fetch = async (url) => {
    sent.push(new URL(url, 'http://localhost/').pathname);
    return answer();
  };
  globalThis.IntersectionObserver = class {
    constructor(callback) {
      comeNear = () => act(() => callback([{ isIntersecting: true }]));
    }
    observe() {}
    disconnect() {}
  };
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  globalThis.IntersectionObserver = realObserver;
  Date.now = realNow;
  console.error = realError;
  setCurrentSession(null);
  window.history.replaceState(null, '', '/');
  restoreMsal?.();
  restoreMsal = undefined;
});

/** The hook as App uses it, with the list as state. */
function show(session, first, props = {}) {
  setCurrentSession(session);
  return renderHook(
    ({ openRecipeId }) => {
      const [recipes, setRecipes] = useState(first);
      usePublicRecipes({ session, isDemo: session === DEMO, recipes, setRecipes, captureSession: always, openRecipeId });
      return { recipes, setRecipes };
    },
    { initialProps: props }
  );
}
const has = (view, id) => view.result.current.recipes.some((r) => r.id === id);

test('the demo shows its own recipes at once, then the public ones, and an update and removal of them', async () => {
  const view = show(DEMO, localLoadRecipes());
  assert.equal(view.result.current.recipes.length, DEMO_RECIPES.length);
  await waitFor(() => assert.ok(has(view, A)));
  assert.equal(view.result.current.recipes.length, DEMO_RECIPES.length + 1);

  offered = [offer({ title: 'Better Pie' })];
  await act(reloadPublicRecipes);
  assert.equal(view.result.current.recipes.find((r) => r.id === A).title, 'Better Pie');
  offered = [];
  await act(reloadPublicRecipes);
  assert.equal(has(view, A), false);
  assert.deepEqual(new Set(sent), new Set(['/api/public/recipes']));
});

/** The real App at the demo's address, as a visitor opens it. */
function openDemo() {
  setCurrentSession(null);
  // Nobody is signed in to Microsoft.
  restoreMsal = replaceMsalClientForTests(fakeMsal().create);
  window.history.replaceState(null, '', '/?demo');
  render(h(App));
}
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
/** A later list arrives while the page is open. */
const bring = async (...recipes) => {
  clock += 1000;
  offered = recipes;
  await act(reloadPublicRecipes);
};
const stored = (id) => localLoadRecipes().find((r) => r.id === id);

test('the demo opens with its own recipes while the public ones never come', async () => {
  answer = () => new Promise(noop);
  openDemo();
  await screen.findByRole('button', { name: DEMO_RECIPES[0].title });
  await waitFor(() => assert.deepEqual(sent, ['/api/public/recipes']));
});

test('an open recipe stays as it is when a newer version comes, and has it once closed', async () => {
  openDemo();
  fireEvent.click(await screen.findByRole('button', { name: 'Pie' }));
  await bring(offer({ title: 'Better Pie' }), offer({ id: B, title: 'Soup' }));
  await screen.findByRole('button', { name: 'Soup' }); // The rest of the list has followed.
  assert.ok(screen.getByRole('dialog', { name: 'Pie' }));
  press('Close');
  await screen.findByRole('button', { name: 'Better Pie' });
  assert.equal(screen.queryByRole('button', { name: 'Pie' }), null);
});

test('what a visitor types into an open form can be saved when the recipe is taken away meanwhile', async () => {
  openDemo();
  fireEvent.click(await screen.findByRole('button', { name: 'Pie' }));
  press('Edit recipe');
  const title = await waitFor(() => {
    const input = document.querySelector('input[name="title"]');
    assert.equal(input?.value, 'Pie');
    return input;
  });
  await bring();
  fireEvent.change(title, { target: { value: 'My Pie' } });
  fireEvent.submit(title.closest('form'));
  await waitFor(() => assert.equal(stored(A)?.title, 'My Pie'));
  await waitFor(() => assert.equal(document.querySelector('input[name="title"]') === null, true));
  assert.equal(stored(A)?.title, 'My Pie');
});

test('a recipe of the visitor deleted while they loaded, here or in another tab, stays deleted', async () => {
  let give;
  answer = () => new Promise((resolve) => (give = resolve));
  const view = show(DEMO, localLoadRecipes());
  const [here, elsewhere] = DEMO_RECIPES;
  localDeleteRecipe(here.id);
  act(() => view.result.current.setRecipes((list) => list.filter((r) => r.id !== here.id)));
  localDeleteRecipe(elsewhere.id);
  await act(async () => give(json({ recipes: offered })));
  await waitFor(() => assert.ok(has(view, A)));
  assert.equal(has(view, here.id), false);
  assert.deepEqual(localLoadRecipes().filter((r) => [here.id, elsewhere.id].includes(r.id)), []);
});

test('an open copy is not taken away until it is closed', async () => {
  const view = show(DEMO, localLoadRecipes());
  await waitFor(() => assert.ok(has(view, A)));
  view.rerender({ openRecipeId: A });
  offered = [];
  await act(reloadPublicRecipes);
  assert.ok(has(view, A));
  view.rerender({ openRecipeId: undefined });
  assert.equal(has(view, A), false);
});

/** What another tab does that reads these public recipes at this time. */
const otherTab = (at, ...recipes) => {
  clock = at;
  localFollowPublicRecipes(recipes.map((r) => ({ ...full, ...r })), at);
};

test('opening and closing a copy does not bring back an older list than another tab has stored', async () => {
  const view = show(DEMO, localLoadRecipes());
  await waitFor(() => assert.ok(has(view, A)));
  otherTab(2000, { title: 'Better Pie' }, { id: B, title: 'Soup' });
  localUpdateRecipe(B, { rating: 5 }, stored(B));
  view.rerender({ openRecipeId: A });
  view.rerender({ openRecipeId: undefined });
  assert.equal(stored(A).title, 'Better Pie');
  assert.equal(stored(B)?.rating, 5);
});

test('closing a copy held open settles that copy alone, unless another tab has read a later list', async () => {
  for (const later of [false, true]) {
    localStorage.clear();
    forgetPublicRecipesForTests();
    clock = 1000;
    offered = [offer(), offer({ id: B, title: 'Soup' })];
    const view = show(DEMO, localLoadRecipes());
    await waitFor(() => assert.ok(has(view, B)));
    view.rerender({ openRecipeId: A });
    clock = 2000;
    offered = [offer({ title: 'Better Pie' }), offer({ id: B, title: 'Soup' })];
    await act(reloadPublicRecipes);
    assert.equal(stored(A).title, 'Pie');
    if (later) otherTab(3000, { title: 'Best Pie' });
    view.rerender({ openRecipeId: undefined });
    assert.equal(stored(A).title, later ? 'Best Pie' : 'Better Pie');
    assert.equal(stored(B)?.title, later ? undefined : 'Soup');
    assert.equal(view.result.current.recipes.find((r) => r.id === A).title, stored(A).title);
    cleanup();
  }
});

test('a list that could be applied only late does not replace the later one of another tab', async () => {
  const first = localLoadRecipes();
  const view = show(DEMO, []);
  await act(reloadPublicRecipes);
  otherTab(2000, { title: 'Better Pie' });
  act(() => view.result.current.setRecipes(first));
  assert.equal(stored(A).title, 'Better Pie');
});

test('a failure leaves the built-in recipes as they are', async () => {
  answer = () => json({ error: 'no' }, 503);
  const first = localLoadRecipes();
  const view = show(DEMO, first);
  await act(reloadPublicRecipes);
  assert.equal(view.result.current.recipes, first);
});

test('an account asks for the list only when it has a copy, and its recipes stay as they are', async () => {
  const [sample] = DEMO_RECIPES;
  show(ACCOUNT, [sample]);
  assert.deepEqual(sent, []);
  const given = [sample, { ...sample, id: A, title: 'Old Pie' }];
  const view = show(ACCOUNT, given);
  await waitFor(() => assert.equal(sent.length, 1));
  offered = [];
  await act(reloadPublicRecipes);
  assert.equal(view.result.current.recipes, given);
  assert.equal(localStorage.length, 0);
});

test('a copy shows its public photo once it is near the screen, and not after it was renamed', async () => {
  await reloadPublicRecipes();
  const photo = () => document.querySelector('img')?.getAttribute('src') ?? null;
  const card = (title) => h(RecipeCard, { recipe: { ...DEMO_RECIPES[0], id: A, title }, onOpen: noop, onToggleFavorite: noop });
  const { rerender } = render(card('Pie'));
  assert.equal(photo(), null, 'asked for before it was near');
  comeNear();
  assert.ok(photo().endsWith(`/api/public/photos/${HASH}`), photo());
  rerender(card('Soup'));
  assert.equal(photo(), null);
});

test('the owner screens are for the owner alone, and only once the API has said so', async () => {
  let give;
  answer = () => new Promise((resolve) => (give = resolve));
  const start = (session) => {
    setCurrentSession(session);
    return { initialProps: session };
  };
  const { result, rerender } = renderHook((session) => useCanPublish(session), start(ACCOUNT));
  assert.equal(result.current, false);
  await waitFor(() => assert.ok(give));
  await act(async () => give(json({ canPublish: true })));
  await waitFor(() => assert.equal(result.current, true));
  assert.deepEqual(sent, ['/api/auth/me']);

  answer = () => json({});
  const other = { ...ACCOUNT, userId: 'u2' };
  setCurrentSession(other);
  rerender(other);
  assert.equal(result.current, false);
  await waitFor(() => assert.equal(sent.length, 2));
  assert.equal(result.current, false);

  setCurrentSession(DEMO);
  rerender(DEMO);
  assert.equal(result.current, false);
  assert.equal(sent.length, 2, 'the demo asked');
});
