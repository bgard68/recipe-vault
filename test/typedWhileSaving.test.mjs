// The real App, over a fake MSAL client and a scripted API that checks If-Match: what is typed into the
// recipe form while it saves is not lost when the save succeeds, and is then saved to the same recipe.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement as h } from 'react';
import { getApiBearerToken, replaceMsalClientForTests } from '../src/api/authEntra.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { App } from '../src/App.tsx';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { ApiError, formSaveErrorMessage, RequestTimeoutError, SignInNotRenewedError } from '../src/utils/errors.ts';
import { account, fakeMsal, tokenResult } from './support/fakeMsal.mjs';
import { jpegOf } from './support/photos.mjs';

// Only how long a failure takes: a busy computer must not make one.
configure({ asyncUtilTimeout: 20_000 });

const NOT_ALL_SAVED = "Your recipe is saved, but your newest changes aren't. Press Save Changes.";
const PASTE_NOT_IN_IT =
  "Your recipe is saved, but the text you pasted isn't in it. To use it, press Fill in the form.";
const PHOTO = 'aaaaaaaaaaaaaaaa';
const POST = 'POST /api/recipes';
const PUT = 'PUT /api/recipes/r1';
const PUBLISH = `${PUT}/publication`;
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
const publication = {
  recipeId: 'r1',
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
};
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
const realConfirm = window.confirm;
let restores;
let msal;
let recipes;
/** The recipes' versions, by id. */
let versions;
let canPublish;
let requests;
let questions;
/** Set to hold or replace an answer: (line) => Response | Promise | undefined. */
let intercept;

const store = (stored, status = 200) => {
  recipes = [stored, ...recipes.filter(({ id }) => id !== stored.id)];
  versions[stored.id] = (versions[stored.id] ?? 0) + 1;
  return json(status, stored, { ETag: `"v${versions[stored.id]}"` });
};

async function api(url, init = {}) {
  const { pathname } = new URL(url, 'http://localhost');
  const line = `${init.method ?? 'GET'} ${pathname}`;
  const headers = new Headers(init.headers);
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  requests.push({ line, body, ifMatch: headers.get('If-Match'), key: headers.get('Idempotency-Key') });
  const special = await intercept(line);
  if (special) return special;
  if (pathname === '/api/health') return json(200, { storage: 'cosmos' });
  if (pathname === '/api/meal-plan') return json(200, { entries: [] }, { ETag: '"p1"' });
  if (pathname === '/api/shopping-list') return json(200, { items: [] }, { ETag: '"l1"' });
  if (pathname === '/api/auth/me') return json(200, { canPublish });
  if (pathname === '/api/publications') {
    return json(200, { publications: [publication], limit: 50, newAccountsLimit: 20, photosLimit: 20, builtIns: [] });
  }
  if (line === PUBLISH) return json(200, publication);
  if (line === POST) return store(recipe('new', '', body), 201);
  const [, id, part] = /^\/api\/recipes\/([^/]+)(\/photo)?$/.exec(pathname) ?? [];
  const before = recipes.find((one) => one.id === id);
  if (line.startsWith('DELETE') && part) return store({ ...before, photo: undefined });
  if (line.startsWith('PUT') && id) {
    const ifMatch = headers.get('If-Match');
    const now = `"v${versions[id]}"`;
    if (ifMatch && ifMatch !== now) return json(412, { error: 'Changed.' }, { ETag: now });
    return store({ ...before, ...body });
  }
  if (id) return json(200, before, { ETag: `"v${versions[id]}"` });
  const etags = Object.fromEntries(recipes.map((one) => [one.id, `"v${versions[one.id]}"`]));
  return json(200, { storage: 'cosmos', recipes, etags, continuationToken: null });
}

beforeEach(() => {
  recipes = [recipe('r1', 'Soup')];
  versions = { r1: 1 };
  canPublish = false;
  requests = [];
  questions = [];
  intercept = () => undefined;
  console.error = () => undefined; // The failures scripted here are logged by design.
  window.confirm = (question) => {
    questions.push(question);
    return false;
  };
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
const closeApp = () => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
};
afterEach(() => {
  closeApp();
  for (const restore of restores) restore();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  window.confirm = realConfirm;
});

/** Not assert.equal(element, null): a failure would print the whole page, which takes minutes. */
const absent = (element, message = 'it is still on the page') => assert.ok(element === null, message);
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
const form = () => document.querySelector('form.modal-panel');
const inForm = (name) => within(form()).getByRole('button', { name });
const field = (name) => form().querySelector(`[name="${name}"]`);
const write = (name, value) => fireEvent.change(field(name), { target: { value } });
const heading = () => document.querySelector('#form-modal-title').textContent;
const note = () => form().querySelector('.form-newer-note').textContent;
const writes = () => requests.filter(({ line }) => !line.startsWith('GET'));
const lines = () => writes().map(({ line }) => line);

/** Holds the answer to the next request of this line; the returned function lets it through, or answers it. */
function hold(line) {
  let give;
  const gate = new Promise((resolve) => (give = resolve));
  intercept = (asked) => {
    if (asked !== line) return undefined;
    intercept = () => undefined;
    return gate;
  };
  return (response) =>
    act(async () => {
      give(response);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
}

async function start() {
  render(h(App));
  msal.script({ loginPopup: () => tokenResult(account('alice')) });
  fireEvent.click(await screen.findByRole('button', { name: /Sign In \/ Create Account/ }));
  await screen.findByRole('button', { name: recipes[0].title });
  if (canPublish) await screen.findByRole('button', { name: 'Manage demo' });
  await settle();
}
async function openEdit() {
  await start();
  fireEvent.click(screen.getByRole('button', { name: recipes[0].title }));
  await settle();
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit Recipe' }).at(-1));
}
async function openNew() {
  await start();
  fireEvent.click(screen.getByRole('button', { name: 'New Recipe' }));
  write('title', 'Stew');
}
/** Presses the form's button and waits until its request is under way. */
async function press(name, line) {
  const count = () => lines().filter((one) => one === line).length;
  const before = count();
  fireEvent.click(inForm(name));
  await waitFor(() => assert.equal(count(), before + 1));
}

test('an edit: what was typed during the save stays, and the next save is an update of the saved version', async () => {
  await openEdit();
  write('title', 'Hot soup');
  const answer = hold(PUT);
  await press('Save Changes', PUT);
  write('notes', 'Aunt May likes it hotter.');
  await answer();

  assert.ok(form(), 'the form closed, and the notes are gone');
  assert.equal(field('notes').value, 'Aunt May likes it hotter.');
  assert.equal(note(), NOT_ALL_SAVED);
  assert.deepEqual([recipes[0].title, recipes[0].notes], ['Hot soup', '']);
  absent(document.querySelector('.detail-header'), 'the recipe opened behind the form');

  // Closing now would still lose something, so it asks.
  fireEvent.click(inForm('Cancel'));
  assert.deepEqual(questions, ['Discard your changes to this recipe?']);

  await press('Save Changes', PUT);
  await waitFor(() => absent(form()));
  assert.equal(recipes[0].notes, 'Aunt May likes it hotter.');
  assert.deepEqual(writes().map(({ ifMatch }) => ifMatch), ['"v1"', '"v2"']);
  absent(screen.queryByRole('alertdialog'), 'our own save was taken for somebody else’s');
});

test('a new recipe: what was typed during the save goes to the same recipe, not to a second one', async () => {
  await openNew();
  const answer = hold(POST);
  await press('Create Recipe', POST);
  write('notes', 'Needs salt.');
  await answer();

  assert.ok(form(), 'the form closed, and the notes are gone');
  assert.equal(note(), NOT_ALL_SAVED);
  assert.equal(heading(), 'Edit Recipe', 'it is saved, so it is no longer a new one');
  assert.equal(field('notes').value, 'Needs salt.');
  await press('Save Changes', 'PUT /api/recipes/new');
  await waitFor(() => absent(form()));
  assert.deepEqual(lines(), [POST, 'PUT /api/recipes/new']);
  assert.equal(writes()[1].ifMatch, '"v1"');
  assert.deepEqual(recipes.map(({ id, notes }) => [id, notes]), [['new', 'Needs salt.'], ['r1', '']]);
  assert.ok(document.querySelector('.detail-header'), 'this save was an edit, which shows the recipe');
});

test('the same when the first try of the save was refused and the app sent it again', async () => {
  await openNew();
  const first = hold(POST);
  await press('Create Recipe', POST);
  write('title', 'Lamb stew');
  await first(json(503, { error: 'Busy.' }));
  assert.ok(form(), 'the form closed, and the new title is gone');
  assert.equal(note(), NOT_ALL_SAVED);
  const [one, again] = writes();
  assert.ok(one.key && one.key === again.key, 'the second try has the key of the first');
  assert.deepEqual([one.body.title, again.body.title], ['Stew', 'Stew']);
  await press('Save Changes', 'PUT /api/recipes/new');
  await waitFor(() => absent(form()));
  assert.deepEqual(recipes.map(({ title }) => title), ['Lamb stew', 'Soup']);
});

test('nothing new was typed, or nothing that Save would send: the form closes as before', async () => {
  for (const typed of ['', '  ']) {
    await openEdit();
    write('title', `Hot soup ${typed.length}`);
    const answer = hold(PUT);
    await press('Save Changes', PUT);
    write('notes', 'Oops');
    write('notes', typed);
    await answer();
    absent(form(), `the form stayed open for ${JSON.stringify(typed)}`);
    assert.ok(document.querySelector('.detail-header'), 'the saved recipe is not shown');
    closeApp();
  }
});

const WAYS = {
  'a tag': () => write('tags', 'winter,'),
  'an ingredient': () => write('ingredientItem', 'lamb'),
  'a star': () => fireEvent.click(inForm('Set rating to 4')),
  'a quick paste': () => {
    fireEvent.click(inForm('Quick paste list'));
    write('bulkIngredients', '2 cups flour');
  },
};
const PASTED = 'Pie. Bake it.';
const pasteRecipeText = () => {
  fireEvent.click(inForm('Paste a recipe'));
  write('pastedRecipe', PASTED);
};
for (const [name, change] of Object.entries(WAYS)) {
  test(`${name} during the save counts as well`, async () => {
    await openNew();
    const answer = hold(POST);
    await press('Create Recipe', POST);
    change();
    await answer();
    assert.ok(form(), 'the form closed');
    assert.equal(note(), NOT_ALL_SAVED);
    if (name === 'a quick paste') assert.equal(field('bulkIngredients').value, '2 cups flour');
  });
}

const PUT_NEW = 'PUT /api/recipes/new';
for (const [name, finish] of Object.entries({
  'the form closes': async () => {
    fireEvent.click(inForm('Cancel'));
    absent(form());
    assert.deepEqual(questions, [], 'nothing is left to ask about');
  },
  'the recipe can be saved as always': async () => {
    write('notes', 'Needs salt.');
    assert.equal(note(), NOT_ALL_SAVED);
    await press('Save Changes', PUT_NEW);
    await waitFor(() => absent(form()));
    assert.equal(recipes[0].notes, 'Needs salt.');
  },
})) {
  test(`text put into the "Paste a recipe" box during the save survives the next save too; without it ${name}`, async () => {
    await openNew();
    const answer = hold(POST);
    await press('Create Recipe', POST);
    pasteRecipeText();
    await answer();
    assert.ok(form(), 'the form closed');
    assert.equal(note(), PASTE_NOT_IN_IT);
    assert.match(form().textContent, /Nothing is saved until you press Save Changes\./);
    // With a change that Save does send, the note is about that first.
    write('description', 'Thick.');
    assert.equal(note(), NOT_ALL_SAVED);

    await press('Save Changes', PUT_NEW);
    await settle();
    assert.ok(form(), 'the form closed, and the pasted text is gone');
    assert.equal(field('pastedRecipe').value, PASTED);
    assert.equal(recipes[0].description, 'Thick.');
    assert.equal(note(), PASTE_NOT_IN_IT);

    fireEvent.click(inForm('Cancel pasting'));
    assert.equal(note(), '');
    await finish();
  });
}

test('text in the "Paste a recipe" box before the first save keeps the form open only beside something newer', async () => {
  await openNew();
  pasteRecipeText();
  await press('Create Recipe', POST);
  await waitFor(() => absent(form()));
  closeApp();

  recipes = [recipe('r1', 'Soup')];
  await openNew();
  pasteRecipeText();
  const answer = hold(POST);
  await press('Create Recipe', POST);
  write('notes', 'Needs salt.');
  await answer();
  assert.equal(note(), NOT_ALL_SAVED);
  await press('Save Changes', PUT_NEW);
  await settle();
  assert.ok(form(), 'the form closed, and the pasted text is gone');
  assert.deepEqual([field('pastedRecipe').value, note()], [PASTED, PASTE_NOT_IN_IT]);
});

test('quick-paste lines that the save did send are nothing newer, also when it ends before the next render', async () => {
  const answers = [];
  const onSubmit = async (input, _photo, _updateDemo, staysOpen) => {
    answers.push([input.ingredients.map(({ item }) => item), staysOpen()]);
  };
  render(h(RecipeFormModal, { initial: null, saving: false, onCancel: () => undefined, onSubmit }));
  write('title', 'Bread');
  fireEvent.click(inForm('Quick paste list'));
  write('bulkIngredients', '2 cups flour');
  await act(async () => void fireEvent.submit(form()));
  assert.deepEqual(answers, [[['flour'], false]]);
});

test('"The form is filled in" goes once that is saved, as the note would contradict it', async () => {
  let staysOpen;
  const props = {
    initial: null,
    onCancel: () => undefined,
    onSubmit: async (_input, _photo, _updateDemo, asked) => void (staysOpen = asked),
    parsePasted: () => ({ ok: true, draft: { title: 'Pie' }, warnings: [] }),
  };
  render(h(RecipeFormModal, { ...props, saving: false }));
  pasteRecipeText();
  fireEvent.click(inForm('Fill in the form'));
  const filledIn = () => within(form()).getByRole('status').textContent;
  assert.match(filledIn(), /^The form is filled in from the pasted recipe\./);
  await act(async () => void fireEvent.submit(form()));
  write('notes', 'Needs salt.');
  act(() => assert.equal(staysOpen(), true));
  assert.equal(note(), NOT_ALL_SAVED);
  assert.equal(filledIn(), '');
});

test('the note goes when the newer change is taken back, and closing does not ask then', async () => {
  await openEdit();
  write('title', 'Hot soup');
  const answer = hold(PUT);
  await press('Save Changes', PUT);
  write('notes', 'Hm');
  await answer();
  assert.ok(form(), 'the form closed, and the notes are gone');
  assert.equal(note(), NOT_ALL_SAVED);
  write('notes', '');
  assert.equal(note(), '');
  fireEvent.click(inForm('Cancel'));
  absent(form());
  assert.deepEqual(questions, []);
});

test('the note makes way for an error, and is back once that is gone and the change still is not saved', async () => {
  await openEdit();
  const answer = hold(PUT);
  write('title', 'Hot soup');
  await press('Save Changes', PUT);
  write('notes', 'Mine.');
  await answer();
  assert.equal(note(), NOT_ALL_SAVED);

  write('title', ' ');
  fireEvent.submit(form());
  await within(form()).findByText('Please enter a recipe title.');
  assert.equal(note(), '');
  write('title', 'Hot soup');
  absent(within(form()).queryByRole('alert'));
  assert.equal(note(), NOT_ALL_SAVED);

  intercept = (line) => (line === PUT ? json(400, { error: 'Too long.' }) : undefined);
  await press('Save Changes', PUT);
  await within(form()).findByText('Too long.');
  assert.equal(note(), '');
  assert.equal(field('notes').value, 'Mine.');
});

test('typed while the photo was being removed: that is done, and is not done again', async () => {
  recipes = [recipe('r1', 'Soup', { photo: PHOTO })];
  const REMOVE = 'DELETE /api/recipes/r1/photo';
  await openEdit();
  fireEvent.click(inForm('Remove photo'));
  const answer = hold(REMOVE);
  await press('Save Changes', REMOVE);
  write('notes', 'Take a better one.');
  await answer();
  assert.ok(form(), 'the form closed, and the notes are gone');
  await press('Save Changes', PUT);
  await waitFor(() => absent(form()));
  assert.deepEqual(lines(), [PUT, REMOVE, PUT]);
  assert.deepEqual([writes()[0].ifMatch, writes()[2].ifMatch], ['"v1"', '"v3"']);
});

test('typed while "Keep my changes" was being saved', async () => {
  await openEdit();
  write('title', 'Hot soup');
  versions.r1 = 7;
  await press('Save Changes', PUT);
  await screen.findByRole('alertdialog');
  const answer = hold(PUT);
  fireEvent.click(screen.getByRole('button', { name: 'Keep my changes' }));
  await waitFor(() => assert.equal(lines().length, 2));
  write('notes', 'Mine.');
  await answer();
  assert.ok(form(), 'the form closed, and the notes are gone');
  assert.equal(note(), NOT_ALL_SAVED);
  await press('Save Changes', PUT);
  await waitFor(() => absent(form()));
  assert.deepEqual(writes().map(({ ifMatch }) => ifMatch), ['"v1"', '"v7"', '"v8"']);
  assert.equal(recipes[0].notes, 'Mine.');
});

test('the demo waits for the newer changes too, and the note says so', async () => {
  canPublish = true;
  await openEdit();
  write('title', 'Hot soup');
  const answer = hold(PUT);
  await press('Save and Update Demo', PUT);
  write('description', 'Very hot.');
  await answer();
  assert.ok(form(), 'the form closed, and the description is gone');
  const both =
    "Your recipe is saved, but your newest changes aren't, and the demo isn't updated. Press Save and Update Demo.";
  assert.equal(note(), both);
  assert.deepEqual(lines(), [PUT]);
  // Taken back, there is nothing more to save, but the demo still waits.
  write('description', '');
  assert.equal(note(), "Your recipe is saved, but the demo isn't updated. Press Save and Update Demo.");
  write('description', 'Very hot.');
  fireEvent.click(inForm('Save and Update Demo'));
  await waitFor(() => assert.deepEqual(lines(), [PUT, PUT, PUBLISH]));
  absent(form());
});

test('a save that fails keeps what was typed meanwhile, and no longer rules out a second copy', async () => {
  await openNew();
  const answer = hold(POST);
  await press('Create Recipe', POST);
  write('notes', 'Needs salt.');
  intercept = (line) => {
    if (line === POST) throw new TypeError('Failed to fetch');
  };
  await answer(json(503, { error: 'Busy.' }));
  const alert = await within(form()).findByRole('alert');
  assert.equal(field('notes').value, 'Needs salt.');
  assert.equal(note(), '', 'it is not known to be saved');
  assert.equal(
    alert.textContent,
    'The recipe service could not be reached, so this recipe may or may not be saved. What you typed is still here. Check your connection, then save it again. If your list then shows it twice, delete the one without your newest changes.'
  );
});

test('every message that promises no second copy drops the promise once the recipe was changed', () => {
  const unclear = [
    new TypeError('Failed to fetch'),
    new RequestTimeoutError(30_000, null),
    new SyntaxError('Unexpected end of JSON input'),
    new SignInNotRenewedError(true),
    new ApiError('still processing', 409),
  ];
  for (const err of unclear) {
    assert.match(formSaveErrorMessage(err, true), /cannot make a second copy|won't create a duplicate/i, err.name);
    const changed = formSaveErrorMessage(err, true, true);
    assert.doesNotMatch(changed, /without changes|cannot make|won't create/i, err.name);
    assert.match(changed, /again\. If your list then shows it twice, delete the one without your newest changes\.$/, err.name);
  }
  // Nothing was saved, or it is an edit: nothing to add.
  const refused = new ApiError('Title is required', 400);
  assert.equal(formSaveErrorMessage(refused, true, true), 'Title is required');
  for (const err of unclear) assert.equal(formSaveErrorMessage(err, false, true), formSaveErrorMessage(err, false));
});

test('a new photo that was saved is not sent again with what was typed meanwhile', async () => {
  const sent = [];
  let finish;
  const props = {
    onCancel: () => undefined,
    onSubmit: (_input, photo, _updateDemo, staysOpen) => {
      sent.push(photo?.kind ?? null);
      return new Promise((resolve) => {
        finish = () => {
          sent.push(staysOpen() ? 'stays' : 'closes');
          resolve();
        };
      });
    },
    shrink: async () => jpegOf(),
  };
  const shown = (initial, saving) => h(RecipeFormModal, { ...props, initial, saving });
  const view = render(shown(null, false));
  write('title', 'Stew');
  const files = [new File(['x'], 'a.png', { type: 'image/png' })];
  await act(async () => void fireEvent.change(field('photoFile'), { target: { files } }));
  fireEvent.submit(form());
  view.rerender(shown(null, true));
  write('notes', 'Needs salt.');
  await act(async () => finish());
  view.rerender(shown(recipe('new', 'Stew'), false));
  fireEvent.submit(form());
  assert.deepEqual(sent, ['set', 'stays', null]);
  await act(async () => finish());
  assert.deepEqual(sent, ['set', 'stays', null, 'closes']);
});
