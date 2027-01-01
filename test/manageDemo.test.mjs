// "Manage demo" and its question about notes and photo in the real App, over a fake MSAL client and a scripted
// API: nobody but the owner sees them or asks for them, no notes or photo go out that the owner has not
// ticked and seen, and nothing is said to have worked before the API said so.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createElement as h, useLayoutEffect } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useFocusAfter } from '../src/hooks/useFocusAfter.ts';
import { useIncludeQuestion } from '../src/hooks/useIncludeQuestion.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';
import { jpegOf } from './support/photos.mjs';

// The first render of the app can take longer than the usual second on a machine that is busy with other
// tests. Only a test that fails waits this long.
configure({ asyncUtilTimeout: 10_000 });

// Photos are only named here, never fetched by an <img>.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const OWNER = account('owner');
const OTHER = account('other');
const PHOTO = 'aaaaaaaaaaaaaaaa';
const NEW_PHOTO = 'bbbbbbbbbbbbbbbb';
// The list is by title and shows 24 at first: these come before all of the app's.
const SOUP = 'A Soup';
const BREAD = 'A Bread';
const CAKE = 'A Cake';

const recipe = (id, title, extra = {}) => ({
  id,
  userId: 'someone',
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
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});
const publication = (recipeId, title, extra = {}) => ({
  recipeId,
  publicId: `seed-pub-${recipeId.charCodeAt(0).toString(16).padStart(16, '0')}`,
  title,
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

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
const { createObjectURL, revokeObjectURL } = URL;
let restores;
let msal;
let recipes;
let publications;
let builtIns;
/** Who the API lets publish. */
let mayPublish;
let requests;
/** Set to hold or replace an answer: (method, path) => Response | Promise | undefined. */
let intercept;

async function api(url, init = {}) {
  const { pathname } = new URL(url, 'http://localhost');
  const method = init.method ?? 'GET';
  requests.push({ line: `${method} ${pathname}`, body: init.body });
  const special = await intercept(method, pathname);
  if (special) return special;
  if (pathname === '/api/health') return json(200, { storage: 'cosmos' });
  if (pathname === '/api/auth/me') return json(200, mayPublish ? { canPublish: true } : {});
  if (pathname === '/api/publications') {
    return json(200, { publications, limit: 50, newAccountsLimit: 20, photosLimit: 20, builtIns });
  }
  if (pathname === '/api/publications/built-ins') {
    for (const change of JSON.parse(init.body).changes) {
      const empty = { recipeId: null, hidden: false, copiedPhoto: null, keepBoth: [] };
      const before = builtIns.find((one) => one.builtInId === change.builtInId) ?? empty;
      builtIns = [...builtIns.filter((one) => one !== before), { ...before, ...change }];
    }
    return json(200, { builtIns });
  }
  const [, id, part] = /^\/api\/recipes\/([^/]+)(?:\/(.+))?$/.exec(pathname) ?? [];
  const stored = recipes.find((r) => r.id === id);
  if (part === 'photo') {
    return new Response(jpegOf(), { status: 200, headers: { 'Content-Type': 'image/jpeg', ETag: `"${stored.photo}"` } });
  }
  if (part === 'publication') {
    const others = publications.filter((one) => one.recipeId !== id);
    if (method === 'DELETE') {
      publications = others;
      return new Response(null, { status: 204 });
    }
    const { notes, ...choices } = JSON.parse(init.body);
    const isOld = (notes !== null && notes !== stored.notes) || (choices.photo !== null && choices.photo !== stored.photo);
    if (isOld) return json(409, { error: 'Changed' });
    const saved = publication(id, stored.title, { ...choices, includesNotes: notes !== null });
    publications = [...others, saved];
    return json(200, saved);
  }
  if (id === 'import') {
    const made = JSON.parse(init.body).recipes.map((r, i) => recipe(`new-${recipes.length + i}`, r.title, r));
    recipes = [...recipes, ...made];
    return json(200, { importedCount: made.length, recipes: made, etags: {} });
  }
  if (id && method === 'PUT') {
    Object.assign(stored, JSON.parse(init.body));
    return json(200, stored, { ETag: '"v2"' });
  }
  if (id) return json(200, stored, { ETag: '"v1"' });
  return json(200, { storage: 'cosmos', recipes, etags: {}, continuationToken: null });
}

beforeEach(() => {
  mayPublish = true;
  recipes = [recipe('a', SOUP, { notes: 'Aunt May is ill.', photo: PHOTO }), recipe('b', BREAD), recipe('c', CAKE)];
  publications = [];
  builtIns = [];
  requests = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = api;
  URL.createObjectURL = () => 'blob:http://localhost/1';
  URL.revokeObjectURL = () => undefined;
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: () => undefined,
  });
  const deps = { getToken: getApiBearerToken, retry: { fetch: api, sleep: async () => undefined, random: () => 0 } };
  restores = [
    replaceMsalClientForTests(msal.create),
    replaceApiDependenciesForTests(deps),
    replacePhotoDependenciesForTests(deps),
  ];
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const toast = () => document.querySelector('.toast')?.textContent;
const sent = (line) => requests.filter((r) => r.line === line);
const bodyOf = (request) => JSON.parse(request.body);
/** The header's button; its More menu for phones holds the same action once opened. */
const headerButton = (label) => document.querySelector(`header button[aria-label="${label}"]`);
const recipeAction = (label) => document.querySelector(`.detail-header button[aria-label="${label}"]`);
const question = (name = /in the demo\?$|to new accounts\?$|for new accounts\?$|^Notes and photo of/) =>
  screen.findByRole('dialog', { name });
const box = (dialog, name) => within(dialog).getByRole('checkbox', { name });
const press = (dialog, name) => fireEvent.click(within(dialog).getByRole('button', { name }));

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: SOUP });
}
async function start() {
  render(h(App));
  await signInAs(OWNER);
  await waitFor(() => assert.ok(headerButton('Manage demo')));
}
const switchOf = (title) => document.querySelector(`[role="switch"][aria-label="${title}, in the demo"]`);
const rowOf = (title) => switchOf(title)?.closest('li');
const stateOf = (title) => rowOf(title)?.querySelector('.md-place').textContent;
const stateSays = (title, text) => waitFor(() => assert.equal(stateOf(title), text));
/** The recipes listed now. */
const listed = () => [...document.querySelectorAll('.md-rows h4')].map((title) => title.textContent);
/** Opens the page and waits for its list. */
async function openPage() {
  fireEvent.click(headerButton('Manage demo'));
  await waitFor(() => assert.ok(switchOf(BREAD)));
}
/** Opens the question from the recipe's row. */
async function openQuestion(title = SOUP) {
  await openPage();
  fireEvent.click(switchOf(title));
  return await choices();
}
/** The question, once the recipe was read for it. */
async function choices() {
  const dialog = await question();
  await within(dialog).findByText('Anyone can see it, without signing in.');
  return dialog;
}
/** Chooses an item of the row's More menu. */
function fromMenu(title, item) {
  clickOn(screen.getByRole('button', { name: `More for ${title}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
}
/** What the notice at the top says: its heading and the line under it. */
const noticeText = () => [...document.querySelectorAll('.md-notice-text > p')].map((line) => line.textContent).join('\n');
const noticeSays = (text) => waitFor(() => assert.equal(noticeText(), text));
const search = (value) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search all recipes' }), { target: { value } });
const pageButton = (name) => screen.getByRole('button', { name });
/** A click with the focus that a real one gives, which fireEvent leaves out. */
const clickOn = (button) => {
  button.focus();
  fireEvent.click(button);
};
// By its words: a failure that prints two whole elements takes minutes.
const wordsOf = (element) => `${element.tagName} ${element.getAttribute('aria-label') ?? element.textContent}`;
const focusIsOn = (element) =>
  waitFor(() => {
    assert.equal(wordsOf(document.activeElement).slice(0, 200), wordsOf(element()).slice(0, 200));
    assert.ok(document.activeElement === element());
  });
const heading = () => screen.getByRole('heading', { name: 'Manage demo' });
const puts = () => requests.filter(({ line }) => /^PUT .*publication$/.test(line));

/** Holds every answer to `line` until the returned function is called. */
function hold(line) {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => (`${method} ${path}` === line ? gate.then(() => undefined) : undefined);
  return () => act(async () => release());
}

test('for anybody but the owner there is no button, no page and no request for what is in the demo', async () => {
  mayPublish = false;
  render(h(App));
  await signInAs(OTHER);
  await waitFor(() => assert.equal(sent('GET /api/auth/me').length, 1));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: SOUP }));
  assert.ok(recipeAction('Share recipe'));
  assert.equal(recipeAction('Put in the demo'), null);
  assert.equal(recipeAction('Take out of the demo'), null);
  assert.equal(headerButton('Manage demo'), null);
  assert.deepEqual(requests.filter(({ line }) => line.includes('publication')), []);
});

test('unticked notes and photo are not sent, and the switch moves only once the API says so', async () => {
  await start();
  const dialog = await openQuestion();
  assert.match(dialog.textContent, /Aunt May is ill\./, 'the notes are shown beside their box');
  assert.deepEqual(['Show my photo', 'Show my notes'].map((n) => box(dialog, n).checked), [false, false]);
  const release = hold('PUT /api/recipes/a/publication');
  press(dialog, 'Put in the demo');
  press(dialog, 'Put in the demo');
  await settle();
  assert.doesNotMatch(toast(), /demo/);
  assert.equal(switchOf(SOUP).checked, false);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.ok(await question(), 'it stays open while it saves');
  await release();
  await waitFor(() => assert.equal(toast(), `“${SOUP}” is in the demo. Anyone can see it.`));
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(switchOf(SOUP).checked, true);
  assert.equal(puts().length, 1, 'pressing twice sends once');
  assert.deepEqual(bodyOf(puts()[0]), { inDemo: true, forNewAccounts: false, notes: null, photo: null });
});

test('the photo can be ticked only once it is on screen', async () => {
  await start();
  const release = hold('GET /api/recipes/a/photo');
  const dialog = await openQuestion();
  const photoBox = () => box(dialog, 'Show my photo');
  assert.equal(photoBox().disabled, true, 'while it loads');
  await release();
  await waitFor(() => assert.equal(photoBox().disabled, false));
  assert.ok(within(dialog).getByRole('img', { name: 'Your photo of this recipe' }));
  fireEvent.click(photoBox());
  press(dialog, 'Put in the demo');
  await waitFor(() => assert.equal(bodyOf(puts()[0]).photo, PHOTO));
});

test('a photo that cannot be shown is not sent, even for a recipe whose photo is in the demo', async () => {
  publications = [publication('a', SOUP, { photo: PHOTO })];
  intercept = (method, path) => (path.endsWith('/photo') ? json(404, { error: 'Not found' }) : undefined);
  await start();
  await openPage();
  fromMenu(SOUP, 'Notes and photo…');
  const dialog = await choices();
  await within(dialog).findByText('Your photo could not be loaded, so it is left out.');
  assert.equal(box(dialog, 'Show my photo').disabled, true);
  press(dialog, 'Update the demo');
  await waitFor(() => assert.equal(bodyOf(puts()[0]).photo, null));
});

test('when the photo was replaced elsewhere, the question says so, and the new one is not ticked', async () => {
  await start();
  const dialog = await openQuestion();
  await waitFor(() => assert.equal(box(dialog, 'Show my photo').disabled, false));
  fireEvent.click(box(dialog, 'Show my photo'));
  recipes = recipes.map((r) => (r.id === 'a' ? { ...r, photo: NEW_PHOTO } : r));
  intercept = (method) => (method === 'PUT' ? json(409, { error: 'Changed' }) : undefined);
  press(dialog, 'Put in the demo');
  assert.match((await within(dialog).findByRole('alert')).textContent, /photo are not the ones you were shown/);
  await waitFor(() => assert.equal(box(dialog, 'Show my photo').checked, false));
  intercept = () => undefined;
  await waitFor(() => assert.equal(within(dialog).getByRole('button', { name: 'Put in the demo' }).disabled, false));
  press(dialog, 'Put in the demo');
  await waitFor(() => assert.equal(puts().length, 2));
  assert.equal(bodyOf(puts()[1]).photo, null);
});

test('after a refusal the choices stay while the recipe is read again, and only the changed notes are unticked', async () => {
  await start();
  await openPage();
  fromMenu(SOUP, 'Give to new accounts');
  const dialog = await choices();
  await waitFor(() => assert.equal(box(dialog, 'Show my photo').disabled, false));
  for (const name of ['Show my photo', 'Show my notes']) fireEvent.click(box(dialog, name));
  const ticks = () => ['Show my photo', 'Show my notes'].map((n) => box(dialog, n).checked);
  recipes = recipes.map((r) => (r.id === 'a' ? { ...r, notes: 'Now something private.' } : r));
  const release = hold('GET /api/recipes/a');
  press(dialog, 'Give to new accounts');
  await within(dialog).findByRole('alert');
  assert.deepEqual(ticks(), [true, true]);
  press(dialog, 'Give to new accounts');
  assert.equal(puts().length, 1, 'not again before the new notes are shown');
  await release();
  await within(dialog).findByText('Now something private.');
  await waitFor(() => assert.deepEqual(ticks(), [true, false]));
  press(dialog, 'Give to new accounts');
  await waitFor(() => assert.equal(puts().length, 2));
  // Still for new accounts only, as was asked for.
  assert.deepEqual(bodyOf(puts()[1]), { inDemo: false, forNewAccounts: true, notes: null, photo: PHOTO });
});

test('while the demo is being updated, the question of another recipe can be closed and does not say that it saves', async () => {
  publications = [publication('b', BREAD, { changed: true })];
  await start();
  // Asked first, as nothing new can be started during an update; then answered in the middle of one.
  await openPage();
  const release = hold('PUT /api/recipes/b/publication');
  clickOn(switchOf(SOUP));
  const dialog = await choices();
  // Behind the question, where only a test can press it.
  fireEvent.click([...document.querySelectorAll('.md-notice button')].find((button) => button.textContent === 'Update all'));
  await waitFor(() => assert.equal(puts().length, 1));
  assert.doesNotMatch(dialog.textContent, /Saving/);
  assert.match(dialog.textContent, /Another update is running/);
  assert.equal(within(dialog).getByRole('button', { name: 'Put in the demo' }).disabled, true);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog'), null);
  await release();
  assert.equal(sent('PUT /api/recipes/a/publication').length, 0);
});

test("the question's late read does not undo a favorite just given", async () => {
  await start();
  fireEvent.click(screen.getByRole('button', { name: SOUP }));
  const old = json(200, recipes[0], { ETag: '"v1"' });
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => (`${method} ${path}` === 'GET /api/recipes/a' ? gate.then(() => old) : undefined);
  await waitFor(() => assert.equal(recipeAction('Put in the demo').disabled, false));
  fireEvent.click(recipeAction('Put in the demo'));
  await question();
  const isFavorite = () => recipeAction('Toggle favorite').getAttribute('aria-pressed');
  fireEvent.click(recipeAction('Toggle favorite'));
  await waitFor(() => assert.equal(sent('PUT /api/recipes/a').length, 1));
  await settle();
  assert.equal(isFavorite(), 'true');
  await act(async () => release());
  await settle();
  assert.equal(isFavorite(), 'true');
});

test('an update of the demo goes no further, and says nothing, once the owner has signed out', async () => {
  publications = [publication('b', BREAD, { changed: true }), publication('c', CAKE, { changed: true })];
  await start();
  await openPage();
  const release = hold('PUT /api/recipes/b/publication');
  fireEvent.click(pageButton('Update all'));
  await waitFor(() => assert.equal(sent('PUT /api/recipes/b/publication').length, 1));
  fireEvent.click(headerButton('Sign out'));
  mayPublish = false;
  await signInAs(OTHER);
  await release();
  await settle();
  assert.equal(sent('PUT /api/recipes/c/publication').length, 0);
  assert.equal(document.querySelector('.manage-demo'), null);
  // "Recently Updated" is a sort order of the list.
  assert.doesNotMatch(document.body.textContent, /Updated\.|Updating|is updated|Bread”|Manage demo/);
});

test('Update all sends what is safe, and offers a look at recipes whose notes or photo changed', async () => {
  recipes = recipes.map((r) => (r.id === 'c' ? { ...r, photo: NEW_PHOTO } : r));
  publications = [
    publication('a', SOUP, { changed: true, notesChanged: true, includesNotes: true }),
    publication('b', BREAD, { changed: true, forNewAccounts: true }),
    publication('c', CAKE, { changed: true, photoChanged: true, photo: PHOTO }),
  ];
  await start();
  await openPage();
  await noticeSays('You edited 3 recipes.\nThe demo shows the old versions.');
  clickOn(pageButton('Update all'));
  await noticeSays(`2 recipes have new notes or a new photo.\nLook at: ${CAKE}, ${SOUP}`);
  assert.equal(toast(), 'Updated.');
  assert.deepEqual(puts().map(({ line }) => line), ['PUT /api/recipes/b/publication']);
  assert.deepEqual(bodyOf(puts()[0]), { inDemo: true, forNewAccounts: true, notes: null, photo: null });
  await focusIsOn(heading);
  assert.equal(screen.queryByRole('button', { name: 'Update all' }), null);
  assert.equal(stateOf(CAKE), 'Edited. Look at the photo before it goes in');

  fireEvent.click(pageButton(`Look at ${SOUP}`));
  const dialog = await choices();
  await within(dialog).findByText('Aunt May is ill.');
  assert.equal(puts().length, 1);
  // What is in the demo is not what is stored: ticking it is a choice for after reading it.
  assert.equal(box(dialog, 'Show my notes').checked, false);
  assert.match(dialog.textContent, /Your notes changed\. Tick the box to show these\./);
});

test('Update all reads the list again, so notes changed since the page was opened are not sent', async () => {
  publications = [publication('a', SOUP, { changed: true, includesNotes: true })];
  await start();
  await openPage();
  publications = [publication('a', SOUP, { changed: true, includesNotes: true, notesChanged: true })];
  fireEvent.click(pageButton('Update all'));
  assert.ok(await screen.findByRole('button', { name: `Look at ${SOUP}` }));
  assert.deepEqual(puts(), []);
  assert.equal(screen.queryByRole('dialog'), null, 'only a press opens the question');
});

test('Update all keeps notes and a photo in the demo that did not change', async () => {
  publications = [publication('a', SOUP, { changed: true, forNewAccounts: true, includesNotes: true, photo: PHOTO })];
  await start();
  await openPage();
  clickOn(pageButton('Update all'));
  await waitFor(() => assert.equal(toast(), 'Updated.'));
  assert.deepEqual(puts().map(bodyOf), [
    { inDemo: true, forNewAccounts: true, notes: 'Aunt May is ill.', photo: PHOTO },
  ]);
  assert.equal(stateOf(SOUP), 'In the demo. New accounts get it too');
});

test('while it updates, the notice says which recipe it is at; one that fails keeps its reason and the button', async () => {
  publications = [publication('b', BREAD, { changed: true }), publication('c', CAKE, { changed: true })];
  await start();
  await openPage();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => {
    if (method !== 'PUT') return undefined;
    return path.includes('/b/') ? gate.then(() => json(422, { error: 'This recipe is too large.' })) : undefined;
  };
  fireEvent.click(pageButton('Update all'));
  await noticeSays(`Updating…\n1 of 2: ${BREAD}`);
  assert.equal(screen.queryByRole('button', { name: 'Update all' }), null);
  assert.equal(switchOf(SOUP).disabled, true);
  await act(async () => release());
  await noticeSays(`1 recipe is updated, 1 is not.\nNot updated: ${BREAD}`);
  assert.match(document.querySelector('.manage-demo [role="status"]').textContent, /1 recipe is updated, 1 is not\. Not updated: A Bread/);
  assert.match(stateOf(BREAD), /This recipe is too large\./);
  assert.equal(stateOf(CAKE), 'In the demo');
  assert.equal(pageButton('Try again').disabled, false);
});

test('an update whose answer was lost counts as done when the list says so', async () => {
  publications = [publication('b', BREAD, { changed: true })];
  await start();
  await openPage();
  intercept = (method) => {
    if (method !== 'PUT') return undefined;
    publications = [publication('b', BREAD)];
    return json(500, { error: 'Internal server error.' });
  };
  fireEvent.click(pageButton('Update all'));
  await waitFor(() => assert.equal(toast(), 'Updated.'));
  assert.equal(stateOf(BREAD), 'In the demo');
  assert.equal(noticeText(), '');
});

test('the texts name only the places a recipe is in', async () => {
  publications = [
    publication('b', BREAD, { changed: true }),
    publication('c', CAKE, { inDemo: false, forNewAccounts: true, changed: true }),
  ];
  await start();
  await openPage();
  assert.equal(stateOf(SOUP), 'Not in the demo');
  assert.equal(stateOf(BREAD), 'Edited. Demo shows the old version');
  assert.equal(stateOf(CAKE), 'Edited. New accounts get the old version');
  assert.equal(noticeText(), 'You edited 2 recipes.\nThe old versions are still in use.');
  clickOn(pageButton(`Update ${CAKE}`));
  await stateSays(CAKE, 'Not in the demo. New accounts get it');
  assert.deepEqual(bodyOf(puts()[0]), { inDemo: false, forNewAccounts: true, notes: null, photo: null });
  assert.equal(noticeText(), 'You edited 1 recipe.\nThe demo shows the old version.');
});

test('the line under the title counts what is really in the demo, and is left out while that is not known', async () => {
  publications = [
    publication('a', SOUP, { forNewAccounts: true }),
    publication('b', BREAD),
    publication('c', CAKE, { inDemo: false, forNewAccounts: true }),
  ];
  builtIns = [{ builtInId: DEMO_RECIPES[0].id, recipeId: null, hidden: true, copiedPhoto: null, keepBoth: [] }];
  await start();
  const release = hold('GET /api/publications');
  fireEvent.click(headerButton('Manage demo'));
  await screen.findByText('Loading your recipes…');
  assert.doesNotMatch(document.querySelector('.manage-demo').textContent, /in the demo/);
  assert.equal(screen.queryAllByRole('switch').length, 0, 'no switch says off before it is known');
  await release();
  await screen.findByText(`${DEMO_RECIPES.length + 1} recipes are in the demo.`);
});

test('the header says that its page is open, and with nothing edited there is no button to update', async () => {
  publications = [publication('b', BREAD)];
  await start();
  assert.equal(headerButton('Manage demo').getAttribute('aria-current'), null);
  await openPage();
  assert.equal(headerButton('Manage demo').getAttribute('aria-current'), 'page');
  assert.equal(noticeText(), '');
  assert.equal(screen.queryByRole('button', { name: 'Update all' }), null);
});

test('a list that could not be loaded says why, and Try again loads it', async () => {
  publications = [publication('b', BREAD)];
  await start();
  intercept = (method, path) => (path === '/api/publications' ? json(500, { error: 'Internal server error.' }) : undefined);
  fireEvent.click(headerButton('Manage demo'));
  await screen.findByText(/^This page could not be loaded\. ./);
  // Bread is in the demo: listed here it would be said not to be.
  assert.deepEqual(listed(), []);
  intercept = () => undefined;
  fireEvent.click(pageButton('Try again'));
  await stateSays(BREAD, 'In the demo');
  assert.equal(stateOf(CAKE), 'Not in the demo');
});

test('a refused Off is said in the row, and the switch stays on', async () => {
  publications = [publication('b', BREAD)];
  await start();
  await openPage();
  intercept = (method) => (method === 'DELETE' ? json(500, { error: 'Internal server error.' }) : undefined);
  clickOn(switchOf(BREAD));
  const problem = await screen.findByRole('alert');
  assert.match(problem.textContent, /changed\. Something went wrong/);
  assert.ok(rowOf(BREAD).contains(problem));
  assert.equal(switchOf(BREAD).checked, true);
  await focusIsOn(() => switchOf(BREAD));
});

test('at the limit pressing a switch says so under the recipe, and sends nothing', async () => {
  publications = Array.from({ length: 50 }, (_, i) => publication(`p${i}`, `Public ${i}`));
  await start();
  await openPage();
  fireEvent.click(switchOf(BREAD));
  await stateSays(BREAD, '50 recipes of your own is the most there can be. Turn one off first.');
  assert.equal(switchOf(BREAD).checked, false);
  assert.deepEqual(puts(), []);
});

test('a search shows the recipes with matches and how many, and clearing it puts the list back', async () => {
  recipes = [...recipes, recipe('d', 'Shakshuka of mine')];
  await start();
  await openPage();
  const all = listed();
  search('shakshuka');
  assert.deepEqual(listed(), ['Shakshuka of mine', 'Smoky Tomato Shakshuka']);
  assert.ok(screen.getByText('2 recipes'));
  search('A BREAD');
  assert.ok(listed().includes(BREAD));
  assert.ok(!listed().includes(SOUP));
  search('no such recipe');
  assert.ok(screen.getByText('No recipes match your search.'));
  search('');
  assert.deepEqual(listed(), all);
});

test('a long list shows 24, then more, and the focus goes to the first new row', async () => {
  recipes = [...recipes, ...Array.from({ length: 40 }, (_, i) => recipe(`r${i}`, `A Dish ${String(i).padStart(2, '0')}`))];
  const total = recipes.length + DEMO_RECIPES.length;
  await start();
  await openPage();
  assert.equal(listed().length, 24);
  clickOn(pageButton(/^Show 24 more/));
  const titles = listed();
  assert.equal(titles.length, 48);
  await focusIsOn(() => switchOf(titles[24]));
  fireEvent.click(pageButton(/^Show 24 more/));
  fireEvent.click(pageButton(`Show ${total - 72} more`));
  assert.equal(listed().length, total);
  assert.equal(screen.queryByRole('button', { name: /^Show \d+ more/ }), null);
});

test('opening the page asks for the list once, and for photos only of rows near the screen', async () => {
  recipes = [...recipes, ...Array.from({ length: 40 }, (_, i) => recipe(`r${i}`, `A Dish ${i}`, { photo: PHOTO }))];
  publications = [publication('b', BREAD)];
  await start();
  await settle();
  const near = [];
  const realObserver = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(tell) {
      this.observe = () => near.push(() => tell([{ isIntersecting: true }]));
    }
    disconnect() {}
  };
  try {
    requests = [];
    await openPage();
    await settle();
    assert.deepEqual(requests.map(({ line }) => line), ['GET /api/publications']);
    // The rows shown first, of 77.
    assert.equal(near.length, 24);
    await act(async () => near.at(-1)());
    await waitFor(() => assert.equal(requests.filter(({ line }) => line.endsWith('/photo')).length, 1));
  } finally {
    cleanup();
    globalThis.IntersectionObserver = realObserver;
  }
});

test('after Copy the focus is still in the row of the same recipe, which is one row', async () => {
  await start();
  await openPage();
  const first = listed().find((title) => DEMO_RECIPES.some((one) => one.title === title));
  assert.ok(pageButton(`Copy all ${DEMO_RECIPES.length}`));
  fromMenu(first, 'Copy to my recipes');
  await stateSays(first, 'In the demo');
  await waitFor(() => assert.equal(switchOf(first).disabled, false));
  await focusIsOn(() => pageButton(`More for ${first}`));
  assert.ok(rowOf(first).contains(document.activeElement));
  assert.equal(listed().filter((title) => title === first).length, 1);
  assert.ok(pageButton(`Copy all ${DEMO_RECIPES.length - 1}`));
});

test('a photo that is not the one in the demo starts unticked, even where the list does not say that it changed', async () => {
  recipes = recipes.map((r) => (r.id === 'a' ? { ...r, photo: NEW_PHOTO } : r));
  publications = [publication('a', SOUP, { photo: PHOTO })];
  await start();
  await openPage();
  fromMenu(SOUP, 'Notes and photo…');
  const dialog = await choices();
  await waitFor(() => assert.equal(box(dialog, 'Show my photo').disabled, false));
  assert.equal(box(dialog, 'Show my photo').checked, false);
  press(dialog, 'Update the demo');
  await waitFor(() => assert.equal(bodyOf(puts()[0]).photo, null));
});

/** The question's hook alone, for what only happens when the list changes under it. */
function questionHook(publish) {
  const said = [];
  const publications = { busy: false, readAgain: async () => ({ list: { publications: [], limit: 50, builtIns: [] } }) };
  const recipeContext = {
    storageMode: 'cosmos',
    notify: (text) => said.push(text),
    versions: new RecipeVersions(),
    setRecipes: () => undefined,
    setSelectedRecipe: () => undefined,
  };
  const changes = () => ({ watch: () => ({ ids: new Set(), stop: () => undefined }) });
  const hook = renderHook(
    (props) => useIncludeQuestion({ canPublish: true, recipeContext, changes, publications, publish, ...props }),
    { initialProps: { recipes } }
  );
  return { said, hook, asked: () => hook.result.current };
}

test('a question whose recipe left the list does not open again when the recipe comes back', async () => {
  const { hook, asked } = questionHook();
  act(() => asked().ask('a', 'put'));
  assert.equal(asked().recipe.id, 'a');
  hook.rerender({ recipes: recipes.slice(1) });
  hook.rerender({ recipes });
  await settle();
  assert.equal(asked().recipe, null);
  assert.equal(sent('GET /api/recipes/a').length, 1, 'nor is it read again');
});

test('a late answer for one recipe leaves the question about another one open', async () => {
  let answer;
  const { hook, said, asked } = questionHook(() => new Promise((resolve) => (answer = resolve)));
  act(() => asked().ask('a', 'put'));
  await waitFor(() => assert.equal(asked().latest.status, 'ready'));
  act(() => void asked().answer({ notes: null, photo: null }));
  hook.rerender({ recipes: recipes.slice(1) });
  act(() => asked().ask('b', 'put'));
  await act(async () => answer({ outcome: 'done', text: 'Soup is in the demo' }));
  assert.equal(asked().recipe.id, 'b');
  assert.deepEqual(said, ['Soup is in the demo']);
  // So that the read does not go on after the test.
  await waitFor(() => assert.equal(asked().latest.status, 'ready'));
});

test('an action started at the very moment the last one ends has its focus seen to as well', () => {
  const button = document.createElement('button');
  const next = document.createElement('button');
  document.body.append(button, next);
  let press = null;
  const { rerender } = renderHook(
    ({ waiting }) => {
      const onStart = useFocusAfter(waiting);
      // As soon as the page shows the end of the first, before React has run its later effects.
      useLayoutEffect(() => press?.(onStart));
    },
    { initialProps: { waiting: true } }
  );
  button.focus();
  press = (onStart) => onStart(() => next);
  rerender({ waiting: false });
  press = null;
  rerender({ waiting: true });
  button.remove();
  rerender({ waiting: false });
  assert.ok(document.activeElement === next);
  next.remove();
});

test('after Try again the focus is on that button if it failed again, else on the heading', async () => {
  publications = [publication('b', BREAD)];
  await start();
  const fails = (method, path) => (path === '/api/publications' ? json(500, { error: 'Internal server error.' }) : undefined);
  intercept = fails;
  fireEvent.click(headerButton('Manage demo'));
  const retry = () => screen.findByRole('button', { name: 'Try again' });
  const first = await retry();
  clickOn(first);
  await waitFor(() => assert.equal(first.isConnected, false));
  await retry();
  await focusIsOn(() => pageButton('Try again'));
  intercept = () => undefined;
  clickOn(pageButton('Try again'));
  await stateSays(BREAD, 'In the demo');
  await focusIsOn(heading);
});

test('after Try again for the own recipes the focus is on the heading', async () => {
  const fails = (method, path) => (path === '/api/recipes' ? json(500, { error: 'Internal server error.' }) : undefined);
  intercept = fails;
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(OWNER) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await waitFor(() => assert.ok(headerButton('Manage demo')));
  fireEvent.click(headerButton('Manage demo'));
  await screen.findByText(/^This page could not be loaded\. ./);
  assert.deepEqual(listed(), []);
  intercept = () => undefined;
  clickOn(pageButton('Try again'));
  await stateSays(SOUP, 'Not in the demo');
  await focusIsOn(heading);
});

test('one refused a moment ago, because it changed since, is offered to look at', async () => {
  recipes = recipes.map((r) => (r.id === 'b' ? { ...r, notes: 'Mine.' } : r));
  publications = [publication('b', BREAD, { changed: true, includesNotes: true })];
  await start();
  await openPage();
  intercept = (method) => {
    if (method !== 'PUT') return undefined;
    publications = [publication('b', BREAD, { changed: true, includesNotes: true, notesChanged: true })];
    return json(409, { error: 'Changed' });
  };
  clickOn(pageButton('Update all'));
  assert.ok(await screen.findByRole('button', { name: `Look at ${BREAD}` }));
  assert.equal(stateOf(BREAD), 'Not changed. Its notes or photo changed a moment ago: look at them first.');
  assert.equal(screen.queryAllByRole('button', { name: 'Update all' }).length, 0);
});

test('an update that failed after the page was left is announced', async () => {
  publications = [publication('b', BREAD, { changed: true })];
  await start();
  await openPage();
  let answer;
  const gate = new Promise((resolve) => (answer = () => resolve(json(422, { error: 'This recipe is too large.' }))));
  intercept = (method) => (method === 'PUT' ? gate : undefined);
  clickOn(pageButton('Update all'));
  await waitFor(() => assert.equal(puts().length, 1));
  fireEvent.click(pageButton('Recipes'));
  await act(async () => answer());
  await waitFor(() => assert.match(toast(), /^Not everything in the demo is updated\./));
});

test('results are gone once the page was left', async () => {
  publications = [publication('b', BREAD, { changed: true }), publication('c', CAKE)];
  await start();
  await openPage();
  intercept = (method) =>
    method === 'PUT' || method === 'DELETE' ? json(422, { error: 'This recipe is too large.' }) : undefined;
  const leaveAndReturn = async () => {
    fireEvent.click(pageButton('Recipes'));
    await openPage();
  };
  clickOn(switchOf(CAKE));
  await screen.findByRole('alert');
  await leaveAndReturn();
  assert.equal(screen.queryAllByRole('alert').length, 0);
  clickOn(pageButton('Update all'));
  await noticeSays(`1 recipe is not updated.\nNot updated: ${BREAD}`);
  await leaveAndReturn();
  await noticeSays('You edited 1 recipe.\nThe demo shows the old version.');
});
