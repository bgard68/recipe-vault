// "Save and Update Demo" in the real App, over a fake MSAL client and a scripted API. Above all: Enter never
// changes the demo, and nothing goes there that was not saved.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, configure, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { App } from '../src/App.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { LINKING_WAIT_MS } from '../src/hooks/usePublications.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError } from '../src/utils/errors.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';
import { jpegOf } from './support/photos.mjs';

// Only how long a failure takes: a busy computer must not make one.
configure({ asyncUtilTimeout: 20_000 });

const PUBLISH = 'PUT /api/recipes/r1/publication';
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
  ingredients: [{ id: 'i1', amount: '1', unit: 'cup', item: 'water' }],
  steps: ['Boil.'],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});
const publicationOf = (recipeId, extra = {}) => ({
  recipeId,
  publicId: 'seed-pub-0123456789abcdef',
  title: 'Soup',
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
let restores;
let msal;
let recipes;
let publications;
let canPublish;
let requests;
/** Set to hold or replace an answer: (line) => Response | Promise | undefined. */
let intercept;

async function api(url, init = {}) {
  const { pathname } = new URL(url, 'http://localhost');
  const method = init.method ?? 'GET';
  const line = `${method} ${pathname}`;
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  requests.push({ line, body });
  const special = await intercept(line);
  if (special) return special;
  if (pathname === '/api/health') return json(200, { storage: 'cosmos' });
  if (pathname === '/api/meal-plan') return json(200, { entries: [] }, { ETag: '"p1"' });
  if (pathname === '/api/shopping-list') return json(200, { items: [] }, { ETag: '"l1"' });
  if (pathname === '/api/auth/me') return json(200, { canPublish });
  if (pathname === '/api/publications') {
    return json(200, { publications, limit: 50, newAccountsLimit: 20, photosLimit: 20, builtIns: [] });
  }
  const [, id, part] = /^\/api\/recipes\/([^/]+)(\/publication)?$/.exec(pathname) ?? [];
  if (part && method === 'DELETE') {
    publications = [];
    return new Response(null, { status: 204 });
  }
  if (part) {
    publications = [publicationOf(id, { ...body, includesNotes: body.notes !== null })];
    return json(200, publications[0]);
  }
  if (id) {
    if (method === 'PUT') {
      const before = recipes.find((one) => one.id === id);
      recipes = recipes.map((one) => (one.id === id ? { ...one, ...body } : one));
      const changed = before.title !== body.title || before.notes !== body.notes;
      publications = publications.map((one) => ({
        ...one,
        changed: one.changed || changed,
        notesChanged: one.includesNotes && before.notes !== body.notes,
      }));
    }
    return json(200, recipes.find((one) => one.id === id), { ETag: '"v2"' });
  }
  return json(200, { storage: 'cosmos', recipes, etags: {}, continuationToken: null });
}

beforeEach(() => {
  recipes = [recipe('r1', 'Soup'), recipe('r2', 'Bread')];
  publications = [publicationOf('r1')];
  canPublish = true;
  requests = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  globalThis.fetch = api;
  msal = fakeMsal({
    acquireTokenSilent: ({ account: who }) => tokenResult(who, 'silent'),
    logoutPopup: () => undefined,
  });
  const deps = { getToken: getApiBearerToken, retry: { fetch: api, sleep: async () => undefined, random: () => 0 } };
  restores = [
    replaceMsalClientForTests(msal.create),
    replaceApiDependenciesForTests(deps),
    replaceKitchenDependenciesForTests(deps),
  ];
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  sessionStorage.clear();
  localStorage.clear();
});

/** Not assert.equal(element, null): a failure would print the whole page, which takes minutes. */
const absent = (element) => assert.ok(element === null, 'it is still on the page');
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const sent = () => requests.map(({ line }) => line).filter((line) => !line.startsWith('GET'));
const published = () => sent().filter((line) => line.includes('/publication'));
const barText = () => document.querySelector('.action-bar-text')?.textContent;
const toastIs = (text) => waitFor(() => assert.equal(document.querySelector('.toast').textContent, text));
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
const form = () => document.querySelector('form.modal-panel');
const inForm = (name) => within(form()).getByRole('button', { name });
const footerButtons = () => [...form().querySelectorAll('.modal-footer button')].map((one) => one.textContent);
const write = (name, value) => fireEvent.change(form().querySelector(`[name="${name}"]`), { target: { value } });
const editButton = () => screen.getAllByRole('button', { name: 'Edit Recipe' }).at(-1);
/** An answer to give from outside. */
function held() {
  let give;
  const answer = new Promise((resolve) => (give = resolve));
  return { answer, give: (response) => act(async () => give(response)) };
}

async function start(who = 'alice') {
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(account(who)) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: recipes[0].title });
  if (canPublish) await screen.findByRole('button', { name: 'Manage demo' });
  else await settle();
}
const demoButton = (name) => document.querySelector(`.detail-header .wide-only[aria-label="${name}"]`);
async function openWindow(title = 'Soup', state = 'Take out of the demo') {
  click(title);
  await waitFor(() => assert.equal(demoButton(state)?.disabled, false));
}
async function edit(title, state) {
  await openWindow(title, state);
  fireEvent.click(editButton());
}

test('a recipe in the demo has both buttons, and only Save Changes submits, so Enter never updates the demo', async () => {
  await start();
  await edit();
  assert.deepEqual(footerButtons(), ['Cancel', 'Save Changes', 'Save and Update Demo']);
  assert.match(form().querySelector('.modal-footer').textContent, /^This recipe is in the demo\./);
  const submits = [...form().querySelectorAll('button')].filter((one) => one.type === 'submit');
  assert.deepEqual(submits.map((one) => one.textContent), ['Save Changes']);
  write('title', 'Hot soup');
  fireEvent.submit(form());
  await toastIs('Recipe updated');
  await settle();
  assert.deepEqual(sent(), ['PUT /api/recipes/r1']);
  absent(form());
});

test('Save and Update Demo saves first, then updates, and says both', async () => {
  await start();
  await edit();
  write('title', 'Hot soup');
  fireEvent.click(inForm('Save and Update Demo'));
  await toastIs('Saved. The demo is updated.');
  assert.deepEqual(sent(), ['PUT /api/recipes/r1', PUBLISH]);
  assert.deepEqual(requests.find(({ line }) => line === PUBLISH).body, {
    inDemo: true,
    forNewAccounts: false,
    notes: null,
    photo: null,
  });
  absent(form());
  assert.equal(barText(), undefined);
});

test('a save that fails keeps the form open, and nothing goes to the demo', async () => {
  await start();
  await edit();
  intercept = (line) => (line === 'PUT /api/recipes/r1' ? json(400, { error: 'Too long.' }) : undefined);
  write('title', 'Hot soup');
  fireEvent.click(inForm('Save and Update Demo'));
  await within(form()).findByRole('alert');
  await settle();
  assert.deepEqual(published(), []);
  // The next, ordinary save does not remember the button pressed before.
  intercept = () => undefined;
  fireEvent.submit(form());
  await toastIs('Recipe updated');
  await settle();
  assert.deepEqual(published(), []);
});

test('what the browser does not accept is not saved by this button either', async () => {
  await start();
  await edit();
  write('title', '');
  fireEvent.click(inForm('Save and Update Demo'));
  await settle();
  assert.ok(form());
  assert.deepEqual(sent(), []);
});

/** Somebody else changed the recipe: the save is refused, and the question is open. */
async function conflict() {
  await start();
  await edit();
  let refused = false;
  intercept = (line) => {
    if (line !== 'PUT /api/recipes/r1' || refused) return undefined;
    refused = true;
    return json(412, { error: 'Changed.' }, { ETag: '"v9"' });
  };
  write('title', 'Hot soup');
  fireEvent.click(inForm('Save and Update Demo'));
  await screen.findByRole('alertdialog');
  assert.deepEqual(published(), []);
}

test('after a conflict, "Keep my changes" goes on to the demo', async () => {
  await conflict();
  click('Keep my changes');
  await toastIs('Saved. The demo is updated.');
  assert.deepEqual(published(), [PUBLISH]);
  assert.equal(recipes[0].title, 'Hot soup');
});

test('after a conflict, "Load their version" does not touch the demo', async () => {
  await conflict();
  click('Load their version');
  await toastIs('Loaded the latest version of this recipe.');
  await settle();
  absent(form());
  assert.deepEqual(published(), []);
});

test('a recipe that turns out to be deleted elsewhere does not touch the demo, whatever is chosen', async () => {
  for (const choice of ['Keep my changes', 'Load their version']) {
    await conflict();
    intercept = (line) => (line.endsWith('/api/recipes/r1') ? json(404, { error: 'Gone.' }) : undefined);
    click(choice);
    await waitFor(() => absent(form()));
    await settle();
    assert.deepEqual(published(), [], choice);
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
    requests = [];
    intercept = () => undefined;
  }
});

test('going back to the form after a conflict forgets the demo', async () => {
  await conflict();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await waitFor(() => absent(screen.queryByRole('alertdialog')));
  fireEvent.submit(form());
  await toastIs('Recipe updated');
  await settle();
  assert.deepEqual(published(), []);
});

test('new notes are asked about after the save, over the recipe, and only what is ticked goes out', async () => {
  publications = [publicationOf('r1', { includesNotes: true })];
  recipes[0].notes = 'Old';
  await start();
  await edit();
  write('notes', 'Aunt May is ill.');
  fireEvent.click(inForm('Save and Update Demo'));
  const question = await screen.findByRole('dialog', { name: /Update “Soup” in the demo/ });
  await within(question).findByRole('checkbox', { name: 'Show my notes' });
  assert.equal(recipes[0].notes, 'Aunt May is ill.', 'saved already');
  assert.deepEqual(published(), []);
  assert.ok(document.querySelector('.detail-header'), 'the recipe is behind it');
  fireEvent.click(within(question).getByRole('button', { name: 'Update the demo' }));
  await waitFor(() => assert.deepEqual(published(), [PUBLISH]));
  assert.equal(requests.find(({ line }) => line === PUBLISH).body.notes, null);
});

test('saved, but not updated: the bar says so without a time limit, and tries again with the recipe as it is then', async () => {
  await start();
  await edit();
  write('title', 'Hot soup');
  intercept = (line) => (line === PUBLISH ? json(422, { error: 'This recipe is too large.' }) : undefined);
  fireEvent.click(inForm('Save and Update Demo'));
  await waitFor(() => assert.equal(barText(), 'Saved. The demo was not updated. This recipe is too large.'));
  assert.ok(button('Try again'));
  assert.equal(document.querySelector('.action-bar-close').getAttribute('aria-label'), 'Close');
  absent(form());
  intercept = () => undefined;
  click('Try again');
  await toastIs('Saved. The demo is updated.');
  assert.equal(barText(), undefined);
});

test('an answer that was lost is not called a failure', async () => {
  await start();
  await edit();
  write('title', 'Hot soup');
  intercept = (line) => (line === PUBLISH ? new Response('<html>') : undefined);
  fireEvent.click(inForm('Save and Update Demo'));
  await waitFor(() => assert.match(barText() ?? '', /^Saved\. We do not know if the demo was updated\./));
});

test('one that was taken out of the demo meanwhile is saved, and is not put back', async () => {
  await start();
  await edit();
  publications = [];
  write('title', 'Hot soup');
  fireEvent.click(inForm('Save and Update Demo'));
  await toastIs('Saved. This recipe is not in the demo any more.');
  assert.deepEqual(published(), []);
});

test('the end of the session ends the update, and the next person hears nothing of it', async () => {
  await start();
  await edit();
  const updating = held();
  intercept = (line) => (line === PUBLISH ? updating.answer : undefined);
  write('title', 'Hot soup');
  fireEvent.click(inForm('Save and Update Demo'));
  await waitFor(() => assert.deepEqual(published(), [PUBLISH]));
  click('Sign out');
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ });
  await updating.give(json(422, { error: 'This recipe is too large.' }));
  await settle();
  assert.equal(barText(), undefined);
});

test('a recipe outside the demo has the same bar as ever', async () => {
  await start();
  await edit('Bread', 'Put in the demo');
  const footer = form().querySelector('.modal-footer');
  assert.deepEqual(footerButtons(), ['Cancel', 'Save Changes']);
  assert.equal(footer.className, 'modal-footer');
  assert.equal(inForm('Save Changes').className, 'btn btn-primary');
  assert.equal(footer.children.length, 2);
});

test('anybody but the owner sees nothing of the demo, and nothing is asked about it', async () => {
  canPublish = false;
  await start();
  click('Soup');
  await settle();
  absent(demoButton('Put in the demo'));
  absent(demoButton('Take out of the demo'));
  fireEvent.click(editButton());
  assert.deepEqual(footerButtons(), ['Cancel', 'Save Changes']);
  assert.ok(!requests.some(({ line }) => line === 'GET /api/publications'));
});

test('while it is not known there is only Save Changes, and no button comes while the form is open', async () => {
  const list = held();
  intercept = (line) => (line === 'GET /api/publications' ? list.answer : undefined);
  await start();
  click('Soup');
  await waitFor(() => assert.equal(demoButton('Put in the demo')?.disabled, true));
  fireEvent.click(editButton());
  assert.deepEqual(footerButtons(), ['Cancel', 'Save Changes']);
  await list.give(json(200, { publications, limit: 50, newAccountsLimit: 20, photosLimit: 20, builtIns: [] }));
  await settle();
  assert.deepEqual(footerButtons(), ['Cancel', 'Save Changes']);
});

test('the window takes the recipe out of the demo and puts it back, and the button keeps the focus', async () => {
  await start();
  await openWindow();
  const pressed = demoButton('Take out of the demo');
  pressed.focus();
  fireEvent.click(pressed);
  await toastIs('“Soup” is not in the demo.');
  assert.ok(document.activeElement === demoButton('Put in the demo'));
  fireEvent.click(demoButton('Put in the demo'));
  await toastIs('“Soup” is in the demo. Anyone can see it.');
  assert.deepEqual(published(), ['DELETE /api/recipes/r1/publication', PUBLISH]);
});

// When the list is first read, the app links the samples of the account by itself. Nobody asked for that, so
// nobody is to hear that something else is running.
const LINKS = 'PUT /api/publications/built-ins';
const ANOTHER = 'Another change of the demo is running. Try again when it is done.';
/** `title`'s window is open, and the app is linking a sample: `linked` is to be given its answer. */
async function whileLinking(title, state) {
  recipes.push(recipe(DEMO_RECIPES[0].id, 'Given'));
  const linked = held();
  intercept = (line) => (line === LINKS ? linked.answer : undefined);
  await start();
  await openWindow(title, state);
  await waitFor(() => assert.deepEqual(sent(), [LINKS]));
  return linked;
}
const links = () => json(200, { builtIns: [] });
const toast = () => document.querySelector('.toast')?.textContent ?? '';

test('a press while the app links by itself waits for that, says nothing, and is done once', async () => {
  const linked = await whileLinking('Bread', 'Put in the demo');
  fireEvent.click(demoButton('Put in the demo'));
  fireEvent.click(demoButton('Put in the demo'));
  await settle();
  assert.deepEqual(sent(), [LINKS]);
  assert.doesNotMatch(toast(), /demo/);
  await linked.give(links());
  await toastIs('“Bread” is in the demo. Anyone can see it.');
  assert.deepEqual(sent(), [LINKS, 'PUT /api/recipes/r2/publication']);
});

test('linking that fails does not stop what was pressed meanwhile', async () => {
  const linked = await whileLinking('Soup');
  fireEvent.click(demoButton('Take out of the demo'));
  await linked.give(json(422, { error: 'No.' }));
  await toastIs('“Soup” is not in the demo.');
});

test('Save and Update Demo waits for the linking too', async () => {
  const linked = await whileLinking('Soup');
  fireEvent.click(editButton());
  write('title', 'Hot soup');
  fireEvent.click(inForm('Save and Update Demo'));
  await waitFor(() => absent(form()));
  await settle();
  assert.deepEqual([sent(), barText()], [[LINKS, 'PUT /api/recipes/r1'], undefined]);
  await linked.give(links());
  await toastIs('Saved. The demo is updated.');
});

test('of two actions of the owner the second is still refused, also while the first one waits', async () => {
  const linked = await whileLinking('Bread', 'Put in the demo');
  fireEvent.click(demoButton('Put in the demo'));
  fireEvent.click(within(document.querySelector('.detail-header')).getByRole('button', { name: 'Close' }));
  await openWindow();
  fireEvent.click(demoButton('Take out of the demo'));
  await toastIs(ANOTHER);
  await linked.give(links());
  // Not the links: this API does not keep them, so they are sent again for the second window.
  const ofRecipes = () => sent().filter((line) => line !== LINKS);
  await waitFor(() => assert.deepEqual(ofRecipes(), ['PUT /api/recipes/r2/publication']));
  await settle();
  assert.equal(ofRecipes().length, 1);
});

test('the wait for the linking has an end: then nothing is sent, and the owner is told', async (t) => {
  const linked = await whileLinking('Bread', 'Put in the demo');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fireEvent.click(demoButton('Put in the demo'));
  await act(async () => t.mock.timers.tick(LINKING_WAIT_MS - 1));
  assert.doesNotMatch(toast(), /demo/);
  await act(async () => t.mock.timers.tick(1));
  t.mock.timers.reset();
  await toastIs(`“Bread”: Not changed. ${ANOTHER}`);
  await linked.give(links());
  await settle();
  assert.deepEqual(sent(), [LINKS]);
});

test('an action that waits is dropped when the owner signs out', async () => {
  const linked = await whileLinking('Bread', 'Put in the demo');
  fireEvent.click(demoButton('Put in the demo'));
  click('Sign out');
  await screen.findByRole('button', { name: /Sign In \/ Create Account/ });
  await linked.give(links());
  await settle();
  assert.deepEqual(sent(), [LINKS]);
});

test('the question before a delete says that the recipe leaves the demo', async () => {
  await start();
  await openWindow();
  click('Delete Recipe');
  assert.match(document.querySelector('.confirm-delete-text').textContent, / It also leaves the demo\.$/);
});

test('a photo that was not saved stops the update too', async () => {
  const stored = recipe('r1', 'Soup');
  let fails = true;
  const saved = [];
  const fakeApi = {
    updateRecipe: async (_id, input) => ({ recipe: { ...stored, ...input }, etag: '"v2"' }),
    getRecipe: async () => ({ recipe: stored, etag: '"v2"' }),
    putPhoto: async () => {
      if (fails) throw new ApiError('No room.', 400);
      return { recipe: { ...stored, photo: 'aaaaaaaaaaaaaaaa' }, etag: '"v3"' };
    },
  };
  const noop = () => undefined;
  const { result } = renderHook(() =>
    useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => () => true,
      notify: noop,
      recipes: [stored],
      setRecipes: noop,
      setSelectedRecipe: noop,
      selectedRecipe: null,
      versions: new RecipeVersions(),
      api: fakeApi,
    })
  );
  const { id: _id, userId: _user, createdAt: _made, updatedAt: _changed, ...input } = stored;
  const photo = { kind: 'set', jpeg: jpegOf() };
  const save = () => result.current.handleSave(input, stored, noop, photo, (one) => saved.push(one.photo));
  await act(() => assert.rejects(save()));
  assert.deepEqual(saved, []);
  fails = false;
  await act(save);
  assert.deepEqual(saved, ['aaaaaaaaaaaaaaaa'], 'once, with the photo');
});
