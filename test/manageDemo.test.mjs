// "Make recipe public" and "Manage demo" in the real App, over a fake MSAL client and a scripted API:
// nobody but the owner sees them or asks for them, no notes or photo go out that the owner has not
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
import { useMakePublicWindow } from '../src/hooks/useMakePublicWindow.ts';
import { demoCountsText, updatedText, updateHint, waitingText } from '../src/utils/demoPanelText.ts';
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
  if (pathname === '/api/publications') return json(200, { publications, limit: 20 });
  const [, id, part] = /^\/api\/recipes\/([^/]+)(?:\/(\w+))?$/.exec(pathname) ?? [];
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
  recipes = [recipe('a', 'Soup', { notes: 'Aunt May is ill.', photo: PHOTO }), recipe('b', 'Bread'), recipe('c', 'Cake')];
  publications = [];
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
const makePublicWindow = () => screen.findByRole('dialog', { name: /^(Make recipe public|Public recipe options)$/ });
const box = (dialog, name) => within(dialog).getByRole('checkbox', { name });
const press = (dialog, name) => fireEvent.click(within(dialog).getByRole('button', { name }));

async function signInAs(who) {
  msal.script({ loginPopup: () => tokenResult(who) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: 'Soup' });
}
async function start() {
  render(h(App));
  await signInAs(OWNER);
  await waitFor(() => assert.ok(headerButton('Manage demo')));
}
async function openWindow(title = 'Soup') {
  fireEvent.click(screen.getByRole('button', { name: title }));
  fireEvent.click(recipeAction('Make public'));
  const dialog = await makePublicWindow();
  await within(dialog).findByRole('checkbox', { name: 'Show it in the demo' });
  return dialog;
}
const PUBLIC = /^My public recipes/;
const OTHERS = /^My other recipes/;
const BUILT_IN = /^Built into the app/;
const heading = (name) => screen.getByRole('button', { name });
const isOpen = (name) => heading(name).getAttribute('aria-expanded') === 'true';
/** The recipes listed in a section now. */
const listed = (name) =>
  [...heading(name).closest('section').querySelectorAll('li h4')].map((title) => title.textContent);
/** Opens the page and waits for its lists. */
async function openPage() {
  fireEvent.click(headerButton('Manage demo'));
  await waitFor(() => assert.match(heading(PUBLIC).textContent, /\d+ of \d+/));
}
/** What the panel at the top says: its heading and the line under it. */
const panelText = () =>
  [...document.querySelectorAll('.md-panel [role="status"] > *')].map((line) => line.textContent).join('\n');
const panelSays = (text) => waitFor(() => assert.equal(panelText(), text));
const waitsFor = (title) =>
  [...document.querySelectorAll('.md-panel li')].find((row) => row.textContent.includes(title))?.textContent;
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
const puts = () => requests.filter(({ line }) => /^PUT .*publication$/.test(line));

/** Holds every answer to `line` until the returned function is called. */
function hold(line) {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => (`${method} ${path}` === line ? gate.then(() => undefined) : undefined);
  return () => act(async () => release());
}

test('for anybody but the owner there is no button, no page and no request for public recipes', async () => {
  mayPublish = false;
  render(h(App));
  await signInAs(OTHER);
  await waitFor(() => assert.equal(sent('GET /api/auth/me').length, 1));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Soup' }));
  assert.ok(recipeAction('Share recipe'));
  assert.equal(recipeAction('Make public'), null);
  assert.equal(headerButton('Manage demo'), null);
  assert.deepEqual(requests.filter(({ line }) => line.includes('publication')), []);
});

test('unticked notes and photo are not sent, and it is public only once the API says so', async () => {
  await start();
  const dialog = await openWindow();
  assert.match(dialog.textContent, /Aunt May is ill\./, 'the notes are shown beside their box');
  assert.deepEqual(
    ['Show it in the demo', 'Give it to new accounts', 'Include my photo', 'Include my notes'].map((n) => box(dialog, n).checked),
    [true, false, false, false]
  );
  const release = hold('PUT /api/recipes/a/publication');
  press(dialog, 'Make public');
  press(dialog, 'Make public');
  await settle();
  assert.doesNotMatch(toast(), /public/);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.ok(await makePublicWindow(), 'it stays open while it saves');
  await release();
  await waitFor(() => assert.equal(toast(), '"Soup" is public now.'));
  assert.equal(screen.queryByRole('dialog', { name: 'Make recipe public' }), null);
  assert.equal(puts().length, 1, 'pressing twice sends once');
  assert.deepEqual(bodyOf(puts()[0]), { inDemo: true, forNewAccounts: false, notes: null, photo: null });
});

test('the photo can be ticked only once it is on screen', async () => {
  await start();
  const release = hold('GET /api/recipes/a/photo');
  const dialog = await openWindow();
  const photoBox = () => box(dialog, 'Include my photo');
  assert.equal(photoBox().disabled, true, 'while it loads');
  await release();
  await waitFor(() => assert.equal(photoBox().disabled, false));
  assert.ok(within(dialog).getByRole('img', { name: 'Your photo of this recipe' }));
  fireEvent.click(photoBox());
  press(dialog, 'Make public');
  await waitFor(() => assert.equal(bodyOf(sent('PUT /api/recipes/a/publication')[0]).photo, PHOTO));
});

test('a photo that cannot be shown is not sent, even for a recipe whose photo is public', async () => {
  publications = [publication('a', 'Soup', { photo: PHOTO })];
  intercept = (method, path) => (path.endsWith('/photo') ? json(404, { error: 'Not found' }) : undefined);
  await start();
  const dialog = await openWindow();
  await within(dialog).findByText(/the public recipe will have no photo/);
  assert.equal(box(dialog, 'Include my photo').disabled, true);
  press(dialog, 'Update');
  await waitFor(() => assert.equal(bodyOf(sent('PUT /api/recipes/a/publication')[0]).photo, null));
});

test('when the photo was replaced elsewhere, the window says so, and the new one is not ticked', async () => {
  await start();
  const dialog = await openWindow();
  await waitFor(() => assert.equal(box(dialog, 'Include my photo').disabled, false));
  fireEvent.click(box(dialog, 'Include my photo'));
  recipes = recipes.map((r) => (r.id === 'a' ? { ...r, photo: NEW_PHOTO } : r));
  intercept = (method) => (method === 'PUT' ? json(409, { error: 'Changed' }) : undefined);
  press(dialog, 'Make public');
  assert.match((await within(dialog).findByRole('alert')).textContent, /photo are not the ones you were shown/);
  await waitFor(() => assert.equal(box(dialog, 'Include my photo').checked, false));
  intercept = () => undefined;
  press(dialog, 'Make public');
  await waitFor(() => assert.equal(sent('PUT /api/recipes/a/publication').length, 2));
  assert.equal(bodyOf(sent('PUT /api/recipes/a/publication')[1]).photo, null);
});

test('after a refusal the choices stay while the recipe is read again, and only the changed notes are unticked', async () => {
  await start();
  const dialog = await openWindow();
  await waitFor(() => assert.equal(box(dialog, 'Include my photo').disabled, false));
  for (const name of ['Show it in the demo', 'Give it to new accounts', 'Include my photo', 'Include my notes']) {
    fireEvent.click(box(dialog, name));
  }
  const ticks = () =>
    ['Show it in the demo', 'Give it to new accounts', 'Include my photo', 'Include my notes'].map((n) => box(dialog, n).checked);
  recipes = recipes.map((r) => (r.id === 'a' ? { ...r, notes: 'Now something private.' } : r));
  const release = hold('GET /api/recipes/a');
  press(dialog, 'Make public');
  await within(dialog).findByRole('alert');
  assert.deepEqual(ticks(), [false, true, true, true]);
  press(dialog, 'Make public');
  assert.equal(puts().length, 1, 'not again before the new notes are shown');
  await release();
  await within(dialog).findByText('Now something private.');
  await waitFor(() => assert.deepEqual(ticks(), [false, true, true, false]));
  press(dialog, 'Make public');
  await waitFor(() => assert.equal(puts().length, 2));
  assert.deepEqual(bodyOf(puts()[1]), { inDemo: false, forNewAccounts: true, notes: null, photo: PHOTO });
});

test('while the demo is being updated, the window of another recipe can be closed and does not say that it saves', async () => {
  publications = [publication('b', 'Bread', { changed: true })];
  await start();
  await openPage();
  const release = hold('PUT /api/recipes/b/publication');
  fireEvent.click(pageButton('Update the demo'));
  await waitFor(() => assert.equal(puts().length, 1));
  fireEvent.click(pageButton('Recipes'));
  const dialog = await openWindow('Cake');
  assert.doesNotMatch(dialog.textContent, /Saving/);
  assert.equal(within(dialog).getByRole('button', { name: 'Make public' }).disabled, true);
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog', { name: 'Make recipe public' }), null);
  await release();
});

test("the window's late read does not undo a favorite just given", async () => {
  await start();
  fireEvent.click(screen.getByRole('button', { name: 'Soup' }));
  const old = json(200, recipes[0], { ETag: '"v1"' });
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => (`${method} ${path}` === 'GET /api/recipes/a' ? gate.then(() => old) : undefined);
  fireEvent.click(recipeAction('Make public'));
  await makePublicWindow();
  const isFavorite = () => recipeAction('Toggle favorite').getAttribute('aria-pressed');
  fireEvent.click(recipeAction('Toggle favorite'));
  await waitFor(() => assert.equal(sent('PUT /api/recipes/a').length, 1));
  await settle();
  assert.equal(isFavorite(), 'true');
  await act(async () => release());
  await settle();
  assert.equal(isFavorite(), 'true');
});

test('Remove in the window asks first too', async () => {
  publications = [publication('b', 'Bread')];
  await start();
  const dialog = await openWindow('Bread');
  assert.match(dialog.textContent, /This recipe is public\. Anyone can see it, without signing in\./);
  press(dialog, 'Remove');
  await settle();
  assert.equal(sent('DELETE /api/recipes/b/publication').length, 0);
  const question = within(dialog).getByRole('group', { name: 'Remove "Bread"? Your own recipe stays.' });
  press(question, 'Remove');
  await waitFor(() => assert.equal(toast(), '"Bread" is not public any more.'));
});

test('an update of the demo goes no further, and says nothing, once the owner has signed out', async () => {
  publications = [publication('b', 'Bread', { changed: true }), publication('c', 'Cake', { changed: true })];
  await start();
  await openPage();
  const release = hold('PUT /api/recipes/b/publication');
  fireEvent.click(screen.getByRole('button', { name: 'Update the demo' }));
  await waitFor(() => assert.equal(sent('PUT /api/recipes/b/publication').length, 1));
  fireEvent.click(headerButton('Sign out'));
  mayPublish = false;
  await signInAs(OTHER);
  await release();
  await settle();
  assert.equal(sent('PUT /api/recipes/c/publication').length, 0);
  assert.equal(document.querySelector('.manage-demo'), null);
  // "Recently Updated" is a sort order of the list.
  assert.doesNotMatch(document.body.textContent, /Updated \d|is updated|Bread"|Manage demo/);
});

test('Update the demo sends what is safe, and offers a look at recipes whose notes or photo changed', async () => {
  publications = [
    publication('a', 'Soup', { changed: true, notesChanged: true, includesNotes: true }),
    publication('b', 'Bread', { changed: true, forNewAccounts: true }),
    publication('c', 'Cake', { changed: true, photoChanged: true, photo: PHOTO }),
  ];
  await start();
  await openPage();
  await panelSays('You changed 3 recipes\nThe demo still shows the old versions.');
  assert.ok(screen.getByText('Puts your new version in the demo and in new accounts.'), 'only Bread is sent');
  clickOn(pageButton('Update the demo'));
  await panelSays('The demo is updated\nIt now shows your new Bread.');
  assert.deepEqual(puts().map(({ line }) => line), ['PUT /api/recipes/b/publication']);
  assert.deepEqual(bodyOf(puts()[0]), { inDemo: true, forNewAccounts: true, notes: null, photo: null });
  await focusIsOn(() => screen.getByRole('heading', { name: 'The demo is updated' }));
  assert.equal(screen.queryByRole('button', { name: 'Update the demo' }), null);
  assert.ok(screen.getByText('Its photo changed too. Look at it first.'));

  fireEvent.click(pageButton('Look at Soup'));
  const dialog = await makePublicWindow();
  await within(dialog).findByText('Aunt May is ill.');
  assert.equal(puts().length, 1);
  // What is public now is not what is stored: ticking it is a choice for after reading it.
  assert.equal(box(dialog, 'Include my notes').checked, false);
  assert.match(dialog.textContent, /changed since you made them public/);
});

test('Update the demo reads the list again, so notes changed since the page was opened are not sent', async () => {
  publications = [publication('a', 'Soup', { changed: true, includesNotes: true })];
  await start();
  await openPage();
  publications = [publication('a', 'Soup', { changed: true, includesNotes: true, notesChanged: true })];
  fireEvent.click(pageButton('Update the demo'));
  assert.ok(await screen.findByRole('button', { name: 'Look at Soup' }));
  assert.deepEqual(puts(), []);
  assert.equal(screen.queryByRole('dialog'), null, 'only a press opens the window');
});

test('Update the demo keeps notes and a photo public that did not change', async () => {
  publications = [publication('a', 'Soup', { changed: true, forNewAccounts: true, includesNotes: true, photo: PHOTO })];
  await start();
  await openPage();
  clickOn(pageButton('Update the demo'));
  await panelSays('The demo is updated\nIt now shows your new Soup.');
  assert.deepEqual(puts().map(bodyOf), [
    { inDemo: true, forNewAccounts: true, notes: 'Aunt May is ill.', photo: PHOTO },
  ]);
});

test('while it updates, the panel says which recipe it is at; one that fails keeps its reason and the button', async () => {
  publications = [publication('b', 'Bread', { changed: true }), publication('c', 'Cake', { changed: true })];
  await start();
  await openPage();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  intercept = (method, path) => {
    if (method !== 'PUT') return undefined;
    return path.includes('/b/') ? gate.then(() => json(422, { error: 'This recipe is too large.' })) : undefined;
  };
  fireEvent.click(pageButton('Update the demo'));
  await panelSays('Updating the demo\n1 of 2: Bread');
  assert.equal(pageButton('Updating…').disabled, true);
  await act(async () => release());
  await panelSays('1 recipe is updated, 1 is not\nThe demo still shows the old version of this one.');
  assert.equal(waitsFor('Bread'), 'BreadThis recipe is too large.');
  assert.equal(waitsFor('Cake'), undefined);
  assert.equal(pageButton('Update the demo').disabled, false);
});

test('an update whose answer was lost counts as done when the list says so', async () => {
  publications = [publication('b', 'Bread', { changed: true })];
  await start();
  await openPage();
  intercept = (method) => {
    if (method !== 'PUT') return undefined;
    publications = [publication('b', 'Bread')];
    return json(500, { error: 'Internal server error.' });
  };
  fireEvent.click(pageButton('Update the demo'));
  await panelSays('The demo is updated\nIt now shows your new Bread.');
});

test('the texts name only the places a recipe is in', () => {
  const demo = { title: 'Soup', inDemo: true, forNewAccounts: false };
  const given = { title: 'Cake', inDemo: false, forNewAccounts: true };
  assert.equal(waitingText([demo]).detail, 'The demo still shows the old version.');
  assert.equal(waitingText([given]).detail, 'New accounts still get the old version.');
  assert.equal(waitingText([demo, given]).detail, 'The demo and new accounts still have the old versions.');
  assert.equal(updateHint([demo, demo]), 'Puts your new versions in the demo.');
  assert.equal(updateHint([given]), 'Puts your new version in new accounts.');
  assert.deepEqual(updatedText([given]), {
    heading: 'New accounts are updated',
    detail: 'New accounts now get your new Cake.',
  });
});

test('the line under the title counts what is really in the demo, and leaves out what is not known', async () => {
  const counts = { builtIn: 34, builtInForNewAccounts: 7 };
  assert.equal(demoCountsText({ ...counts, mine: null }), '34 recipes in the demo are built into the app.');
  assert.match(demoCountsText({ ...counts, mine: [] }), /^The demo shows 34 recipes, all built into the app\. .* with 7\.$/);
  publications = [
    publication('a', 'Soup', { forNewAccounts: true }),
    publication('b', 'Bread'),
    publication('c', 'Cake', { inDemo: false, forNewAccounts: true }),
  ];
  await start();
  await openPage();
  const all = DEMO_RECIPES.length;
  assert.ok(
    screen.getByText(`The demo shows ${all + 2} recipes: 2 of yours and ${all} built into the app. New accounts start with 9.`)
  );
});

test('the header says that its page is open, and with nothing changed there is no button to update', async () => {
  publications = [publication('b', 'Bread')];
  await start();
  assert.equal(headerButton('Manage demo').getAttribute('aria-current'), null);
  await openPage();
  assert.equal(headerButton('Manage demo').getAttribute('aria-current'), 'page');
  await panelSays('The demo shows your latest recipes.');
  assert.equal(screen.queryByRole('button', { name: 'Update the demo' }), null);
});

test('a list that could not be loaded says why, and Try again loads it', async () => {
  publications = [publication('b', 'Bread')];
  await start();
  intercept = (method, path) => (path === '/api/publications' ? json(500, { error: 'Internal server error.' }) : undefined);
  fireEvent.click(headerButton('Manage demo'));
  await screen.findByText(/^Your public recipes could not be loaded\. ./);
  // Bread is public: listed here it would be said not to be.
  assert.deepEqual(listed(OTHERS), []);
  intercept = () => undefined;
  fireEvent.click(pageButton('Try again'));
  await waitFor(() => assert.deepEqual(listed(PUBLIC), ['Bread']));
  assert.deepEqual(listed(OTHERS), ['Cake', 'Soup']);
});

test('Remove asks first, a double click removes nothing unasked, and the focus goes on to the next card', async () => {
  publications = [publication('a', 'Soup', { forNewAccounts: true }), publication('b', 'Bread'), publication('c', 'Cake')];
  await start();
  await openPage();
  const deletes = () => requests.filter(({ line }) => line.startsWith('DELETE')).length;
  const remove = (title) => {
    clickOn(pageButton(`Remove ${title}`));
    clickOn(pageButton('Remove'));
  };
  fireEvent.click(pageButton('Remove Soup'), { detail: 1 });
  const question = screen.getByRole('group', { name: 'Remove "Soup"? Your own recipe stays.' });
  assert.ok(document.activeElement === question);
  assert.match(question.textContent, /Accounts that already have it keep it\./);
  // The second click of a double click lands on what is there by now.
  fireEvent.click(pageButton('Remove'), { detail: 2 });
  assert.equal(deletes(), 0);
  fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
  await focusIsOn(() => pageButton('Remove Soup'));

  remove('Soup');
  await waitFor(() => assert.equal(toast(), '"Soup" is not public any more.'));
  assert.equal(deletes(), 1);
  await focusIsOn(() => pageButton('Options for Bread'));
  remove('Cake');
  await focusIsOn(() => pageButton('Options for Bread'));
  await waitFor(() => assert.deepEqual(listed(PUBLIC), ['Bread']));
  remove('Bread');
  await waitFor(() => assert.deepEqual(listed(PUBLIC), []));
  await focusIsOn(() => heading(PUBLIC));
});

test('a refused removal is said, and the recipe stays in the list', async () => {
  publications = [publication('b', 'Bread')];
  await start();
  await openPage();
  intercept = (method) => (method === 'DELETE' ? json(500, { error: 'Internal server error.' }) : undefined);
  fireEvent.click(pageButton('Remove Bread'));
  fireEvent.click(pageButton('Remove'));
  assert.match((await screen.findByRole('alert')).textContent, /"Bread": We could not remove it\. Something went wrong/);
  assert.deepEqual(listed(PUBLIC), ['Bread']);
});

test('a recipe made public moves to the public ones, and the focus goes with it', async () => {
  await start();
  await openPage();
  assert.ok(screen.getByText('These are not in the demo or given to new accounts.'));
  clickOn(pageButton('Make Bread public'));
  const dialog = await makePublicWindow();
  await within(dialog).findByRole('checkbox', { name: 'Show it in the demo' });
  press(dialog, 'Make public');
  await waitFor(() => assert.equal(toast(), '"Bread" is public now.'));
  assert.deepEqual([listed(PUBLIC), listed(OTHERS)], [['Bread'], ['Cake', 'Soup']]);
  await focusIsOn(() => pageButton('Options for Bread'));
});

test('at the limit the page says so, and no more recipes can be made public', async () => {
  publications = Array.from({ length: 20 }, (_, i) => publication(`p${i}`, `Public ${i}`));
  await start();
  await openPage();
  assert.ok(screen.getByText('20 of 20 recipes are public. Remove one before you add another.'));
  assert.equal(pageButton('Make Bread public').disabled, true);
});

test('a search opens the sections with matches, and clearing it puts them back', async () => {
  recipes = [...recipes, recipe('d', 'Shakshuka of mine')];
  publications = [publication('b', 'Bread')];
  await start();
  await openPage();
  const open = () => [PUBLIC, OTHERS, BUILT_IN].map(isOpen);
  fireEvent.click(heading(PUBLIC));
  assert.deepEqual(open(), [false, true, false]);
  search('shakshuka');
  assert.deepEqual(open(), [false, true, true]);
  assert.deepEqual([listed(OTHERS), listed(BUILT_IN)], [['Shakshuka of mine'], ['Smoky Tomato Shakshuka']]);
  assert.match(heading(BUILT_IN).textContent, /1 found/);
  search('BREAD');
  assert.deepEqual(open(), [true, false, false]);
  // Closed by hand in a search, it is only closed in that search.
  fireEvent.click(heading(PUBLIC));
  assert.deepEqual(open(), [false, false, false]);
  search('');
  assert.deepEqual(open(), [false, true, false]);
  assert.equal(listed(OTHERS).length, 3);
});

test('a long list shows 12, then more, and the focus goes to the first new row', async () => {
  recipes = [...recipes, ...Array.from({ length: 40 }, (_, i) => recipe(`r${i}`, `Dish ${String(i).padStart(2, '0')}`))];
  await start();
  await openPage();
  assert.equal(listed(OTHERS).length, 12);
  clickOn(pageButton(/^Show 24 more/));
  const titles = listed(OTHERS);
  assert.equal(titles.length, 36);
  await focusIsOn(() => pageButton(`Make ${titles[12]} public`));
  fireEvent.click(pageButton(/^Show 7 more/));
  assert.equal(listed(OTHERS).length, 43);
  assert.equal(screen.queryByRole('button', { name: /^Show \d+ more/ }), null);
});

test('opening the page asks for the public list once, and for photos only of rows near the screen', async () => {
  recipes = [...recipes, ...Array.from({ length: 40 }, (_, i) => recipe(`r${i}`, `Dish ${i}`, { photo: PHOTO }))];
  publications = [publication('b', 'Bread')];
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
    // The public card and the 12 rows shown first, of 42.
    assert.equal(near.length, 13);
    await act(async () => near.at(-1)());
    await waitFor(() => assert.equal(requests.filter(({ line }) => line.endsWith('/photo')).length, 1));
  } finally {
    cleanup();
    globalThis.IntersectionObserver = realObserver;
  }
});

test('after Copy the focus goes to the next recipe that can be copied', async () => {
  await start();
  await openPage();
  fireEvent.click(heading(BUILT_IN));
  const [first, second] = DEMO_RECIPES;
  assert.ok(pageButton(`Copy all ${DEMO_RECIPES.length} to my recipes`));
  clickOn(pageButton(`Copy ${first.title} to my recipes`));
  await waitFor(() => assert.ok(!screen.queryByRole('button', { name: `Copy ${first.title} to my recipes` })));
  await focusIsOn(() => pageButton(`Copy ${second.title} to my recipes`));
  assert.ok(pageButton(`Copy all ${DEMO_RECIPES.length - 1} to my recipes`));
});

test('a photo that is not the public one starts unticked, even where the list does not say that it changed', async () => {
  recipes = recipes.map((r) => (r.id === 'a' ? { ...r, photo: NEW_PHOTO } : r));
  publications = [publication('a', 'Soup', { photo: PHOTO })];
  await start();
  const dialog = await openWindow();
  await waitFor(() => assert.equal(box(dialog, 'Include my photo').disabled, false));
  assert.equal(box(dialog, 'Include my photo').checked, false);
  press(dialog, 'Update');
  await waitFor(() => assert.equal(bodyOf(puts()[0]).photo, null));
});

/** The window's hook alone, for what only happens when the list changes under it. */
function windowHook(publish) {
  const said = [];
  const publications = { busy: false, readAgain: async () => ({ list: { publications: [], limit: 20 } }), publish };
  const recipeContext = {
    storageMode: 'cosmos',
    notify: (text) => said.push(text),
    versions: new RecipeVersions(),
    setRecipes: () => undefined,
    setSelectedRecipe: () => undefined,
  };
  const changes = () => ({ watch: () => ({ ids: new Set(), stop: () => undefined }) });
  const hook = renderHook(
    (props) => useMakePublicWindow({ canPublish: true, recipeContext, changes, publications, ...props }),
    { initialProps: { recipes } }
  );
  return { said, hook, window: () => hook.result.current };
}

test('a window whose recipe left the list does not open again when the recipe comes back', async () => {
  const { hook, window } = windowHook();
  act(() => window().open('a'));
  assert.equal(window().recipe.id, 'a');
  hook.rerender({ recipes: recipes.slice(1) });
  hook.rerender({ recipes });
  await settle();
  assert.equal(window().recipe, null);
  assert.equal(sent('GET /api/recipes/a').length, 1, 'nor is it read again');
});

test('a late answer for one recipe leaves the window of another one open', async () => {
  let answer;
  const { hook, said, window } = windowHook(() => new Promise((resolve) => (answer = resolve)));
  act(() => window().open('a'));
  act(() => void window().publish(recipes[0], {}, false));
  hook.rerender({ recipes: recipes.slice(1) });
  act(() => window().open('b'));
  await act(async () => answer({ outcome: 'done', text: 'Soup is public' }));
  assert.equal(window().recipe.id, 'b');
  assert.deepEqual(said, ['Soup is public']);
  // So that the read does not go on after the test.
  await waitFor(() => assert.equal(window().latest.status, 'ready'));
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

test('a failed removal is said although a search has closed the section meanwhile', async () => {
  publications = [publication('b', 'Bread')];
  await start();
  await openPage();
  let answer;
  const gate = new Promise((resolve) => (answer = () => resolve(json(500, { error: 'Internal server error.' }))));
  intercept = (method) => (method === 'DELETE' ? gate : undefined);
  clickOn(pageButton('Remove Bread'));
  clickOn(pageButton('Remove'));
  search('shakshuka');
  assert.equal(isOpen(PUBLIC), false);
  await act(async () => answer());
  const problem = await screen.findByRole('alert');
  assert.match(problem.textContent, /"Bread": We could not remove it\./);
  assert.equal(problem.closest('[hidden]'), null);
  // The same element: a new one would be read out again.
  search('');
  assert.equal(isOpen(PUBLIC), true);
  assert.ok(screen.getByRole('alert') === problem);
});

test('what became of a copy is said although its section was closed meanwhile', async () => {
  await start();
  await openPage();
  fireEvent.click(heading(BUILT_IN));
  const [first] = DEMO_RECIPES;
  const release = hold('POST /api/recipes/import');
  clickOn(pageButton(`Copy ${first.title} to my recipes`));
  assert.ok(pageButton('Working…').disabled);
  fireEvent.click(heading(BUILT_IN));
  await release();
  const status = () => heading(BUILT_IN).closest('section').querySelector('[role="status"]');
  // Its photo cannot be read here, without a canvas.
  await waitFor(() => assert.match(status().textContent, /copied\. 1 photo was not added/));
  assert.equal(isOpen(BUILT_IN), false);
  assert.equal(status().closest('[hidden]'), null);
});

test('after Try again the focus is on that button if it failed again, else on the heading', async () => {
  publications = [publication('b', 'Bread')];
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
  await waitFor(() => assert.deepEqual(listed(PUBLIC), ['Bread']));
  await focusIsOn(() => heading(PUBLIC));
});

test('after Try again for the own recipes the focus is on their heading', async () => {
  const fails = (method, path) => (path === '/api/recipes' ? json(500, { error: 'Internal server error.' }) : undefined);
  intercept = fails;
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(OWNER) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await waitFor(() => assert.ok(headerButton('Manage demo')));
  await openPage();
  const retry = await screen.findByRole('button', { name: 'Try again' });
  intercept = () => undefined;
  clickOn(retry);
  await waitFor(() => assert.deepEqual(listed(OTHERS), ['Bread', 'Cake', 'Soup']));
  await focusIsOn(() => heading(OTHERS));
});

test('the title says options for a recipe that is public, and does not change before the window closes', async () => {
  publications = [publication('b', 'Bread')];
  await start();
  await openPage();
  clickOn(pageButton('Options for Bread'));
  const title = () => screen.queryByRole('dialog')?.querySelector('h2').textContent;
  assert.equal(title(), 'Public recipe options', 'also before it is read');
  const dialog = await makePublicWindow();
  await within(dialog).findByRole('checkbox', { name: 'Show it in the demo' });
  const titles = new Set();
  const seen = new MutationObserver(() => titles.add(title()));
  seen.observe(document.body, { childList: true, subtree: true, characterData: true });
  press(dialog, 'Remove');
  press(within(dialog).getByRole('group', { name: /^Remove/ }), 'Remove');
  await waitFor(() => assert.equal(title(), undefined));
  seen.disconnect();
  assert.deepEqual([...titles].filter(Boolean), ['Public recipe options']);
});

test('with nothing public there is no panel', async () => {
  await start();
  await openPage();
  assert.equal(document.querySelectorAll('.md-panel').length, 0);
});

test('one refused a moment ago, because it changed since, is offered to look at', async () => {
  publications = [publication('b', 'Bread', { changed: true })];
  await start();
  await openPage();
  intercept = (method) => (method === 'PUT' ? json(409, { error: 'Changed' }) : undefined);
  clickOn(pageButton('Update the demo'));
  assert.ok(await screen.findByRole('button', { name: 'Look at Bread' }));
  assert.equal(screen.queryAllByRole('button', { name: 'Update the demo' }).length, 0);
});

test('an update that failed after the page was left is announced', async () => {
  publications = [publication('b', 'Bread', { changed: true })];
  await start();
  await openPage();
  let answer;
  const gate = new Promise((resolve) => (answer = () => resolve(json(422, { error: 'This recipe is too large.' }))));
  intercept = (method) => (method === 'PUT' ? gate : undefined);
  clickOn(pageButton('Update the demo'));
  await waitFor(() => assert.equal(puts().length, 1));
  fireEvent.click(pageButton('Recipes'));
  await act(async () => answer());
  await waitFor(() => assert.match(toast(), /^Not everything in the demo is updated\./));
});

test('results are gone once the page was left', async () => {
  publications = [publication('b', 'Bread', { changed: true }), publication('c', 'Cake')];
  await start();
  await openPage();
  intercept = (method) =>
    method === 'PUT' || method === 'DELETE' ? json(422, { error: 'This recipe is too large.' }) : undefined;
  const leaveAndReturn = async () => {
    fireEvent.click(pageButton('Recipes'));
    await openPage();
  };
  clickOn(pageButton('Remove Cake'));
  clickOn(pageButton('Remove'));
  await screen.findByRole('alert');
  await leaveAndReturn();
  assert.equal(screen.queryAllByRole('alert').length, 0);
  clickOn(pageButton('Update the demo'));
  await panelSays('1 recipe is not updated\nThe demo still shows the old version of this one.');
  await leaveAndReturn();
  await panelSays('You changed 1 recipe\nThe demo still shows the old version.');
});
