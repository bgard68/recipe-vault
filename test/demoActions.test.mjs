// What the switches, questions and buttons of "Manage demo" send (useManageDemo's `demo`), against a fake API
// that answers as the contract says. Above all: no notes or photo of the owner's go out unasked, and nothing
// that failed or is not known is said to have worked.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, configure, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { captureApiSession, setCurrentSession } from '../src/api/authSessionStore.ts';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { useAddBuiltIns } from '../src/hooks/useAddBuiltIns.ts';
import { useManageDemo } from '../src/hooks/useManageDemo.ts';
import { photoToBase64 } from '../src/utils/backupPhotos.ts';
import { copiesNotLinkedText } from '../src/utils/demoActionText.ts';
import { LinkTakenError } from '../src/utils/publicationMessages.ts';
import { RecipeChanges } from '../src/utils/recipeChanges.ts';
import { jpegOf } from './support/photos.mjs';

// Only how long a failure takes: a busy computer must not make one.
configure({ asyncUtilTimeout: 20_000 });

const PHOTO = 'aaaaaaaaaaaaaaaa';
const COPIED = 'cccccccccccccccc';
// One that has notes of the app's, which are no secret of the owner's.
const SAMPLE = DEMO_RECIPES.find(({ notes }) => notes.trim() !== '');
const S = SAMPLE.id;
const OTHER = DEMO_RECIPES.find(({ id }) => id !== S);
const SESSION = { userId: 'u1', provider: 'entra-external-id', storage: 'cosmos' };

const own = (id, more = {}) => ({
  ...SAMPLE, title: `Dish ${id}`, notes: '', photo: undefined, rating: 0, favorite: false, ...more, id, userId: 'u1',
});
const copy = (more = {}) => own('copy', { title: SAMPLE.title, notes: SAMPLE.notes, photo: COPIED, ...more });
const link = (more = {}) => ({ builtInId: S, recipeId: null, hidden: false, copiedPhoto: null, keepBoth: [], ...more });
const linked = (more = {}) => link({ recipeId: 'copy', copiedPhoto: COPIED, ...more });
const publication = (recipeId, more = {}) => ({
  recipeId,
  publicId: 'seed-pub-0123456789abcdef',
  title: recipeId,
  inDemo: true,
  forNewAccounts: false,
  includesNotes: false,
  photo: null,
  publishedAt: '2026-01-02T00:00:00Z',
  changed: false,
  notesChanged: false,
  photoChanged: false,
  ...more,
});
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ETag: '"v1"' } });

const realFetch = globalThis.fetch;
const realError = console.error;
let recipes;
let publications;
let builtIns;
/** False: an API from before the links. */
let knowsLinks;
let requests;
/** (line) => Response | Promise | undefined, in place of the answer and before anything is done. */
let refuse;
/** The same after it was done: the answer was lost. */
let lose;
let said;
let restores;

const change = ({ builtInId, keepBoth = [], ...more }) => {
  const before = builtIns.find((one) => one.builtInId === builtInId) ?? link({ builtInId });
  builtIns = [
    ...builtIns.filter((one) => one !== before),
    { ...before, ...more, keepBoth: [...new Set([...before.keepBoth, ...keepBoth])] },
  ];
};
const publicationOf = (id) => publications.find((one) => one.recipeId === id);

function serve(method, path, body) {
  if (path === '/api/auth/me') return json(200, { canPublish: true });
  if (path === '/api/publications') {
    return json(200, { publications, limit: 50, ...(knowsLinks && { newAccountsLimit: 20, photosLimit: 20, builtIns }) });
  }
  if (path === '/api/publications/built-ins') {
    for (const one of body.changes) change(one);
    const off = new Set(builtIns.filter(({ hidden }) => hidden).map(({ recipeId }) => recipeId));
    publications = publications
      .map((one) => (off.has(one.recipeId) ? { ...one, inDemo: false } : one))
      .filter((one) => one.inDemo || one.forNewAccounts);
    return json(200, { builtIns });
  }
  const [, id, part = ''] = /^\/api\/recipes\/([^/]+)(?:\/(.+))?$/.exec(path) ?? [];
  const stored = recipes.find((one) => one.id === id);
  if (part === '') return json(200, stored);
  const others = publications.filter((one) => one.recipeId !== id);
  if (part === 'publication/places') {
    publications = [...others, { ...publicationOf(id), ...body }];
  } else if (method === 'DELETE') {
    publications = others;
    return new Response(null, { status: 204 });
  } else {
    const { notes, photo, ...rest } = body;
    if ((notes !== null && notes !== stored.notes) || (photo !== null && photo !== stored.photo)) {
      return json(409, { error: 'Changed' });
    }
    if (rest.appPhoto && !builtIns.some((one) => one.recipeId === id)) return json(400, { error: 'Not linked' });
    publications = [...others, publication(id, { ...rest, photo, includesNotes: notes !== null })];
  }
  return json(200, publicationOf(id));
}

beforeEach(() => {
  recipes = [];
  publications = [];
  builtIns = [];
  knowsLinks = true;
  requests = [];
  refuse = () => undefined;
  lose = () => undefined;
  said = [];
  console.error = () => undefined; // The failures scripted here are logged by design.
  const api = async (url, init = {}) => {
    const { pathname } = new URL(url, 'http://localhost');
    const line = `${init.method ?? 'GET'} ${pathname}`;
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ line, body });
    const refused = await refuse(line);
    if (refused) return refused;
    const answer = serve(init.method ?? 'GET', pathname, body);
    return (await lose(line)) ?? answer;
  };
  globalThis.fetch = api;
  const deps = { getToken: async () => 'token', retry: { fetch: api, sleep: async () => undefined, random: () => 0 } };
  restores = [replaceApiDependenciesForTests(deps), replacePhotoDependenciesForTests(deps)];
  setCurrentSession(SESSION);
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  globalThis.fetch = realFetch;
  console.error = realError;
  setCurrentSession(null);
});

/** The page over the recipes as they are now. */
async function open({ view = 'manage-demo' } = {}) {
  const versions = new RecipeVersions();
  const changing = new RecipeChanges();
  const changes = () => changing;
  const notify = (text) => said.push(text);
  const hook = renderHook(
    (props) => {
      const [listed, setRecipes] = useState(recipes);
      const recipeContext = {
        storageMode: 'cosmos', captureSession: captureApiSession, notify, setRecipes, setSelectedRecipe: () => undefined, versions,
      };
      const list = { recipes: listed, loading: false, loadError: null, fetchUserRecipes: async () => undefined };
      const readForRefresh = async () => ({ outcome: 'dropped' });
      return useManageDemo({ session: SESSION, view, recipeContext, changes, readForRefresh, ...list, ...props });
    },
    { initialProps: {} }
  );
  await waitFor(() => assert.equal(hook.result.current.canPublish, true));
  if (view === 'manage-demo') await waitFor(() => assert.equal(hook.result.current.publications.status, 'ready'));
  await act(async () => undefined);
  await waitFor(() => assert.equal(hook.result.current.publications.linking, false));
  const before = requests.length;
  const demo = () => hook.result.current.demo;
  return {
    hook,
    demo,
    press: (work) => act(async () => work(demo())),
    /** What was sent since the page was open, beside reading. */
    writes: () => requests.slice(before).filter(({ line }) => !line.startsWith('GET')),
  };
}
const ready = async ({ demo }) => waitFor(() => assert.deepEqual(demo().question.latest, { status: 'ready', readingAgain: false }));

test('a recipe without notes or photo goes in and out of the demo at once', async () => {
  recipes = [own('a')];
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  assert.deepEqual(page.writes(), [
    { line: 'PUT /api/recipes/a/publication', body: { inDemo: true, forNewAccounts: false, notes: null, photo: null } },
  ]);
  assert.match(said.at(-1), /“Dish a” is in the demo\. Anyone can see it\./);
  await page.press((demo) => demo.turnOff({ recipe: recipes[0] }));
  assert.equal(page.writes().at(-1).line, 'DELETE /api/recipes/a/publication');
  assert.deepEqual(publications, []);
  assert.match(said.at(-1), /is not in the demo\./);
});

test('notes and a photo are asked about first, and only what is ticked goes out', async () => {
  recipes = [own('a', { notes: 'Aunt May is ill.', photo: PHOTO })];
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  assert.deepEqual(page.writes(), []);
  assert.deepEqual([page.demo().question.recipe.id, page.demo().question.purpose], ['a', 'put']);
  await ready(page);
  await page.press((demo) => demo.question.answer({ notes: null, photo: PHOTO }));
  assert.deepEqual(page.writes().map(({ body }) => body), [
    { inDemo: true, forNewAccounts: false, notes: null, photo: PHOTO },
  ]);
  assert.equal(page.demo().question.recipe, null);
});

test('when the notes changed a moment ago, nothing goes out and the question shows them anew', async () => {
  recipes = [own('a', { notes: 'Old' })];
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  await ready(page);
  recipes = [{ ...recipes[0], notes: 'New' }];
  await page.press((demo) => demo.question.answer({ notes: 'Old', photo: null }));
  await ready(page);
  assert.deepEqual([publications, page.demo().question.recipe.notes], [[], 'New']);
  assert.match(page.demo().question.problem, /^Not changed\./);
});

test('what the app has no copy of is turned off and on by its link alone', async () => {
  const page = await open();
  await page.press((demo) => demo.turnOff({ builtInId: S }));
  await page.press((demo) => demo.turnOn({ builtInId: S }));
  assert.deepEqual(page.writes().map(({ body }) => body.changes), [
    [{ builtInId: S, hidden: true }],
    [{ builtInId: S, hidden: false }],
  ]);
  assert.equal(page.demo().builtIns[0].hidden, false);
});

test('an unedited copy is turned on by its link, and its photo and notes of the app are not asked about', async () => {
  recipes = [copy()];
  builtIns = [linked({ hidden: true })];
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0], builtInId: S }));
  assert.deepEqual(page.writes().map(({ body }) => body), [{ changes: [{ builtInId: S, recipeId: 'copy', hidden: false }] }]);
  assert.equal(page.demo().question.recipe, null);
});

test('an edited copy goes out with the notes and the photo it has from the app, without a question', async () => {
  recipes = [copy({ steps: ['My way'] })];
  builtIns = [linked()];
  const page = await open();
  await page.press((demo) => demo.update('copy'));
  assert.deepEqual(page.writes().map(({ body }) => body), [
    { inDemo: true, forNewAccounts: false, notes: SAMPLE.notes, photo: null, appPhoto: true },
  ]);
});

test('an edited copy with notes of the owner is asked about', async () => {
  recipes = [copy({ notes: 'Aunt May is ill.' })];
  builtIns = [linked()];
  const page = await open();
  await page.press((demo) => demo.update('copy'));
  assert.deepEqual([page.writes(), page.demo().question.purpose], [[], 'update']);
  await ready(page);
});

test('turning a copy off hides it and the recipe of the app in one request, and new accounts keep it', async () => {
  recipes = [copy({ steps: ['My way'] })];
  builtIns = [linked()];
  publications = [publication('copy', { forNewAccounts: true })];
  const page = await open();
  await page.press((demo) => demo.turnOff({ recipe: recipes[0], builtInId: S }));
  assert.equal(page.writes().length, 1);
  const { inDemo, forNewAccounts } = page.hook.result.current.publications.publications[0];
  assert.deepEqual([inDemo, forNewAccounts, page.demo().builtIns[0].hidden], [false, true, true]);
});

test('new accounts are changed without touching the demo, and the last place gone ends it', async () => {
  recipes = [own('a')];
  publications = [publication('a')];
  const page = await open();
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, true));
  assert.deepEqual(page.writes().at(-1), {
    line: 'PUT /api/recipes/a/publication/places', body: { inDemo: true, forNewAccounts: true },
  });
  await page.press((demo) => demo.turnOff({ recipe: recipes[0] }));
  assert.deepEqual(page.writes().at(-1).body, { inDemo: false, forNewAccounts: true });
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, false));
  assert.equal(page.writes().at(-1).line, 'DELETE /api/recipes/a/publication');
});

// Two devices: this page was opened, and then the other one changed something.
const PLACES = 'PUT /api/recipes/a/publication/places';

test('a recipe that another device took out of the demo is not put back by a change for new accounts', async () => {
  recipes = [own('a')];
  publications = [publication('a', { forNewAccounts: true })];
  const page = await open();
  publications = [publication('a', { inDemo: false, forNewAccounts: true })];
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, false));
  assert.deepEqual(page.writes().map(({ line }) => line), ['DELETE /api/recipes/a/publication']);
  assert.deepEqual(publications, []);
});

test('a recipe that another device took from new accounts is not given to them by a change of the demo', async () => {
  recipes = [own('a')];
  publications = [publication('a', { forNewAccounts: true })];
  const page = await open();
  publications = [publication('a')];
  await page.press((demo) => demo.turnOff({ recipe: recipes[0] }));
  assert.deepEqual(page.writes().map(({ line }) => line), ['DELETE /api/recipes/a/publication']);
  assert.deepEqual(publications, []);
});

test('a place that another device added stays when the other one is turned off', async () => {
  recipes = [own('a')];
  publications = [publication('a')];
  const page = await open();
  publications = [publication('a', { forNewAccounts: true })];
  await page.press((demo) => demo.turnOff({ recipe: recipes[0] }));
  publications = [publication('a', { forNewAccounts: true })];
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, false));
  assert.deepEqual(page.writes(), [
    { line: PLACES, body: { inDemo: false, forNewAccounts: true } },
    { line: PLACES, body: { inDemo: true, forNewAccounts: false } },
  ]);
});

test('one that is not public at all any more needs no request to be turned off', async () => {
  recipes = [own('a')];
  publications = [publication('a', { forNewAccounts: true })];
  for (const turnOff of [
    (demo) => demo.turnOff({ recipe: recipes[0] }),
    (demo) => demo.setForNewAccounts({ recipe: recipes[0] }, false),
  ]) {
    const page = await open();
    const before = publications;
    publications = [];
    await page.press(turnOff);
    assert.deepEqual([page.writes(), page.demo().failures.size], [[], 0]);
    assert.deepEqual(page.hook.result.current.publications.publications, []);
    publications = before;
    cleanup();
  }
});

test('one that is not public any more is given to new accounts anew: not in the demo, and its notes are asked about', async () => {
  recipes = [own('a'), own('b', { notes: 'Mine' })];
  publications = [publication('a'), publication('b')];
  const page = await open();
  publications = [];
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, true));
  assert.deepEqual(page.writes().map(({ body }) => body), [
    { inDemo: false, forNewAccounts: true, notes: null, photo: null },
  ]);
  publications = [];
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[1] }, true));
  assert.deepEqual([page.writes().length, page.demo().question.recipe?.id, page.demo().question.purpose], [1, 'b', 'give']);
});

test('putting a recipe in the demo keeps what another device said of new accounts', async () => {
  recipes = [own('a'), own('b')];
  publications = [publication('a', { inDemo: false, forNewAccounts: true })];
  const page = await open();
  publications = [publication('b', { inDemo: false, forNewAccounts: true })];
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  await page.press((demo) => demo.turnOn({ recipe: recipes[1] }));
  assert.deepEqual(page.writes().map(({ body }) => [body.inDemo, body.forNewAccounts]), [[true, false], [true, true]]);
});

test('an answer about a recipe that was taken out of the demo meanwhile does not put it back', async () => {
  recipes = [own('a', { notes: 'Mine' })];
  for (const left of [[], [publication('a', { inDemo: false, forNewAccounts: true })]]) {
    publications = [publication('a', { includesNotes: true })];
    const page = await open();
    await page.press((demo) => demo.openOptions('a'));
    await ready(page);
    publications = left;
    // Also when it is pressed again, with the new list on screen.
    for (let press = 0; press < 2; press += 1) {
      await page.press((demo) => demo.question.answer({ notes: 'Mine', photo: null }));
      assert.deepEqual(page.writes(), []);
      assert.match(page.demo().question.problem, /^Not changed\. /);
    }
    cleanup();
  }
});

test('notes ticked for one place do not go to another that was added meanwhile, until that is on screen', async () => {
  recipes = [own('a', { notes: 'Mine' })];
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  await ready(page);
  publications = [publication('a', { inDemo: false, forNewAccounts: true })];
  await page.press((demo) => demo.question.answer({ notes: 'Mine', photo: null }));
  assert.deepEqual(page.writes(), []);
  await page.press((demo) => demo.question.answer({ notes: 'Mine', photo: null }));
  assert.deepEqual(page.writes()[0].body, { inDemo: true, forNewAccounts: true, notes: 'Mine', photo: null });
});

test('"Use mine" does not turn on what another device has taken out of the demo', async () => {
  recipes = [own('a', { title: SAMPLE.title })];
  builtIns = [link({ hidden: true })];
  publications = [publication('a')];
  const page = await open();
  publications = [];
  await page.press((demo) => demo.takeMine(demo.offers));
  assert.deepEqual(page.writes().map(({ body }) => body.changes), [[{ builtInId: S, recipeId: 'a' }]]);
  assert.equal(builtIns[0].hidden, true);
});

test('when the list cannot be read again nothing is sent, and it is not said to be unclear', async () => {
  recipes = [own('a'), own('b')];
  publications = [publication('a', { forNewAccounts: true })];
  const page = await open();
  refuse = (line) => (line === 'GET /api/publications' ? new Response('<html>') : undefined);
  await page.press((demo) => demo.turnOff({ recipe: recipes[0] }));
  await page.press((demo) => demo.turnOn({ recipe: recipes[1] }));
  assert.deepEqual(page.writes(), []);
  for (const id of ['a', 'b']) assert.match(page.demo().failures.get(id) ?? '', /^Not changed\. /);
});

test('giving a recipe with notes to new accounts asks first, and leaves the demo alone', async () => {
  recipes = [own('a', { notes: 'Mine' })];
  const page = await open();
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, true));
  assert.deepEqual([page.writes(), page.demo().question.purpose], [[], 'give']);
  await ready(page);
  await page.press((demo) => demo.question.answer({ notes: null, photo: null }));
  assert.deepEqual(page.writes()[0].body, { inDemo: false, forNewAccounts: true, notes: null, photo: null });
});

test('a refusal without a code is under its row with the words of the server', async () => {
  recipes = [own('a'), own('b')];
  refuse = (line) => (line.startsWith('PUT') ? json(422, { error: 'This recipe is too long to make public.' }) : undefined);
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  assert.deepEqual([...page.demo().failures], [['a', 'Not changed. This recipe is too long to make public.']]);
  assert.equal(page.demo().working, null);
  assert.deepEqual(said, []);
});

test('a lost answer counts as done only once the list says so', async () => {
  recipes = [own('a')];
  const unreadable = (line) => (line.startsWith('PUT') ? new Response('<html>') : undefined);
  lose = unreadable;
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  assert.match(said.at(-1), /is in the demo/);
  assert.equal(page.demo().failures.size, 0);

  lose = () => undefined;
  refuse = unreadable;
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, true));
  assert.match(page.demo().failures.get('a'), /^We do not know if it was changed\./);
});

test('at the limit nothing is sent, and the row says why', async () => {
  recipes = [own('a')];
  publications = Array.from({ length: 50 }, (_, i) => publication(`p${i}`));
  const page = await open();
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  assert.deepEqual(page.writes(), []);
  assert.equal(page.demo().failures.get('a'), '50 recipes of your own is the most there can be. Turn one off first.');
});

test('"Update all" sends what needs no look, also a copy that was never public, and keeps what each shows', async () => {
  recipes = [own('a'), own('b', { notes: 'Mine' }), copy({ steps: ['My way'] })];
  publications = [
    publication('a', { changed: true, forNewAccounts: true }),
    publication('b', { changed: true, notesChanged: true, includesNotes: true }),
  ];
  builtIns = [linked()];
  const page = await open();
  await page.press((demo) => demo.updateAll());
  assert.deepEqual(page.writes().map(({ line }) => line), [
    'PUT /api/recipes/a/publication',
    'PUT /api/recipes/copy/publication',
  ]);
  assert.equal(page.writes()[0].body.forNewAccounts, true);
  assert.deepEqual(page.demo().updated, { updated: 2, failed: 0 });
  assert.equal(said.at(-1), 'Updated.');
});

test('"Update all" reaches what only new accounts get, and leaves it out of the demo', async () => {
  recipes = [own('a'), own('b', { notes: 'New' }), copy({ steps: ['My way'] })];
  const given = { inDemo: false, forNewAccounts: true, changed: true };
  publications = [
    publication('a', given),
    publication('b', { ...given, notesChanged: true, includesNotes: true }),
    publication('copy', given),
  ];
  builtIns = [linked({ hidden: true })];
  const page = await open();
  await page.press((demo) => demo.updateAll());
  assert.deepEqual(page.writes().map(({ line, body }) => [line, body.inDemo, body.forNewAccounts]), [
    ['PUT /api/recipes/a/publication', false, true],
    ['PUT /api/recipes/copy/publication', false, true],
  ]);
});

test('an update asks about notes or a photo that changed, and only then', async () => {
  const shown = { includesNotes: true, photo: PHOTO, changed: true };
  const cases = [
    ['changed notes', { notes: 'New', photo: PHOTO }, { ...shown, notesChanged: true }, null],
    ['a changed photo', { notes: 'N', photo: COPIED }, { ...shown, photoChanged: true }, null],
    ['the same of both', { notes: 'N', photo: PHOTO }, shown, { notes: 'N', photo: PHOTO }],
    ['emptied notes', { notes: '', photo: PHOTO }, { ...shown, notesChanged: true }, { notes: null, photo: PHOTO }],
    ['a removed photo', { notes: 'N' }, { ...shown, photoChanged: true }, { notes: 'N', photo: null }],
    ['notes left out before', { notes: 'N', photo: PHOTO }, { ...shown, includesNotes: false }, { notes: null, photo: PHOTO }],
  ];
  for (const places of [{ inDemo: true, forNewAccounts: false }, { inDemo: false, forNewAccounts: true }]) {
    for (const [name, mine, was, goesOut] of cases) {
      recipes = [own('a', mine)];
      publications = [publication('a', { ...was, ...places })];
      const page = await open();
      await page.press((demo) => demo.update('a'));
      const expected = goesOut ? [{ ...places, ...goesOut }] : [];
      assert.deepEqual(page.writes().map(({ body }) => body), expected, name);
      assert.equal(page.demo().question.recipe?.id, goesOut ? undefined : 'a', name);
      page.hook.unmount();
    }
  }
});

test('the photo of one that new accounts start with is not asked about when only they get it', async () => {
  const { id, title, notes } = INITIAL_RECIPES[0];
  recipes = [own('a', { title, notes, photo: PHOTO })];
  builtIns = [link({ builtInId: id, recipeId: 'a' })];
  const page = await open();
  await page.press((demo) => demo.setForNewAccounts({ recipe: recipes[0] }, true));
  assert.equal(page.demo().question.recipe, null);
  assert.deepEqual(page.writes()[0].body, { inDemo: false, forNewAccounts: true, notes, photo: null });
});

test('straight after a save the list is read again, so that new notes do not go out unasked', async () => {
  recipes = [own('a', { notes: 'Old' })];
  publications = [publication('a', { includesNotes: true })];
  const page = await open();
  const saved = { ...recipes[0], notes: 'Aunt May is ill.' };
  recipes = [saved];
  publications = [{ ...publications[0], changed: true, notesChanged: true }];
  await page.press((demo) => demo.tryUpdate('a', saved));
  assert.deepEqual([page.writes(), page.demo().question.recipe?.id], [[], 'a']);
});

test('straight after a save what goes out is the saved recipe', async () => {
  recipes = [copy()];
  builtIns = [linked()];
  const page = await open();
  const saved = { ...recipes[0], steps: ['Mine'], photo: undefined };
  recipes = [saved];
  await page.press((demo) => demo.tryUpdate('copy', saved));
  assert.deepEqual(page.writes()[0].body, { inDemo: true, forNewAccounts: false, notes: SAMPLE.notes, photo: null });
});

test('an update never makes a recipe public that is not, and says so when the list cannot be read', async () => {
  recipes = [own('a'), copy({ steps: ['Mine'] })];
  builtIns = [linked({ hidden: true })];
  const page = await open();
  await page.press((demo) => demo.update('a'));
  await page.press((demo) => demo.update('copy'));
  assert.deepEqual([page.writes(), said], [[], []]);
  refuse = (line) => (line === 'GET /api/publications' ? json(403, { error: 'No' }) : undefined);
  await page.press((demo) => demo.update('a'));
  assert.match(page.demo().failures.get('a'), /^Not changed\./);
});

test('"Update all" says which one failed', async () => {
  recipes = [own('a'), copy({ steps: ['My way'] })];
  publications = [publication('a', { changed: true })];
  builtIns = [linked()];
  refuse = (line) => (line === 'PUT /api/recipes/copy/publication' ? json(422, { error: 'Too long.' }) : undefined);
  const page = await open();
  await page.press((demo) => demo.updateAll());
  assert.deepEqual(page.demo().updated, { updated: 1, failed: 1 });
  assert.match(page.demo().failures.get('copy'), /Too long\./);
});

test('updating a copy keeps the photo of the app that it shows', async () => {
  recipes = [copy({ steps: ['Newer'] })];
  builtIns = [linked()];
  publications = [publication('copy', { changed: true, appPhoto: true })];
  const page = await open();
  await page.press((demo) => demo.update('copy'));
  assert.equal(page.writes()[0].body.appPhoto, true);
});

test('recipes of the same name are offered once, and not where the name is there twice or was answered', async () => {
  recipes = [own('a', { title: ` ${SAMPLE.title.toUpperCase()} ` }), own('b', { title: OTHER.title }), own('c', { title: OTHER.title })];
  const page = await open();
  assert.deepEqual(page.demo().offers.map(({ builtInId, recipeId }) => [builtInId, recipeId]), [[S, 'a']]);
  await page.press((demo) => demo.keepBoth(demo.offers));
  assert.deepEqual(page.demo().offers, []);
  assert.deepEqual(page.writes()[0].body.changes, [{ builtInId: S, keepBoth: ['a'] }]);
});

test('"Use mine" sends nothing out, and does not take a recipe out of the demo that is in it', async () => {
  recipes = [own('a', { title: SAMPLE.title })];
  builtIns = [link({ hidden: true })];
  publications = [publication('a')];
  const page = await open();
  await page.press((demo) => demo.takeMine(demo.offers));
  assert.deepEqual(page.writes(), [
    { line: 'PUT /api/publications/built-ins', body: { changes: [{ builtInId: S, recipeId: 'a', hidden: false }] } },
  ]);
  assert.equal(publications[0].inDemo, true);
});

test('a sample of the account is linked by itself when the page opens, once', async () => {
  recipes = [own(S, { title: 'Renamed' })];
  const { demo } = await open();
  await waitFor(() => assert.equal(demo().builtIns[0]?.recipeId, S));
  assert.deepEqual(requests.filter(({ line }) => line.startsWith('PUT')).map(({ body }) => body), [
    { changes: [{ builtInId: S, recipeId: S }] },
  ]);
  assert.deepEqual(said, []);
});

test('linking a sample that fails is not tried again and again', async () => {
  recipes = [own(S)];
  refuse = (line) => (line.startsWith('PUT') ? json(422, { error: 'No' }) : undefined);
  await open();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  assert.equal(requests.filter(({ line }) => line.startsWith('PUT')).length, 1);
});

test('with an API from before the links, it is not known what is linked, and nothing is guessed', async () => {
  recipes = [own(S), own('a', { title: OTHER.title })];
  knowsLinks = false;
  const page = await open();
  assert.deepEqual([page.demo().builtIns, page.demo().offers, page.writes()], [null, [], []]);
});

/** The page when its list cannot be used. */
async function openFailing() {
  const changing = new RecipeChanges();
  const context = { storageMode: 'cosmos', notify: () => undefined, setRecipes: () => undefined, versions: new RecipeVersions() };
  const options = {
    session: SESSION, view: 'manage-demo', recipes: [], loading: false, loadError: null, changes: () => changing,
    readForRefresh: async () => ({ outcome: 'dropped' }), fetchUserRecipes: async () => undefined, recipeContext: context,
  };
  const hook = renderHook(() => useManageDemo(options));
  await waitFor(() => assert.equal(hook.result.current.publications.status, 'failed'));
  return hook;
}

test('two links of one recipe, or a damaged one, are no answer', async () => {
  for (const damaged of [[link(), link()], [link({ hidden: 'no' })], [link({ copiedPhoto: '../x' })], [null], {}]) {
    builtIns = damaged;
    const hook = await openFailing();
    assert.equal(hook.result.current.demo.builtIns, null);
    hook.unmount();
  }
  // Said of a recipe that this version of the app does not have: no harm.
  builtIns = [link({ builtInId: '__proto__' }), link({ builtInId: 'seed-not-there', hidden: 7 }), link()];
  const { demo } = await open();
  assert.deepEqual(demo().builtIns, [link()]);
});

test('an open recipe has the list read too, and what goes wrong there is said in passing', async () => {
  recipes = [own('a')];
  refuse = (line) => (line.startsWith('PUT') ? json(403, { error: 'No' }) : undefined);
  const page = await open({ view: 'recipes' });
  assert.equal(page.demo().builtIns, null);
  page.hook.rerender({ recipeOpen: true });
  await waitFor(() => assert.deepEqual(page.demo().builtIns, []));
  await page.press((demo) => demo.turnOn({ recipe: recipes[0] }));
  assert.match(said.at(-1), /^“Dish a”: Not changed\./);
  assert.equal(page.demo().failures.size, 0);
});

test('once the session has ended nothing more is sent, and nobody is told the result', async () => {
  recipes = [own('a'), own('b')];
  publications = [publication('a', { changed: true }), publication('b', { changed: true })];
  refuse = (line) => {
    if (line.startsWith('PUT')) setCurrentSession({ ...SESSION, userId: 'u2' });
  };
  const page = await open();
  await page.press((demo) => demo.updateAll());
  assert.equal(page.writes().length, 1);
  assert.deepEqual(said, []);
});

test('a link that another tab was quicker with is not explained as changed notes or a changed photo', async () => {
  recipes = [copy()];
  builtIns = [linked()];
  const page = await open();
  refuse = (line) => (line === 'PUT /api/publications/built-ins' ? json(409, { error: 'Taken' }) : undefined);
  await page.press((demo) => demo.turnOff({ recipe: recipes[0], builtInId: S }));
  const [reason] = page.demo().failures.values();
  assert.equal(reason, 'Not changed. This was changed somewhere else. Reload the page, then try again.');
});

test('after copying, a taken link says to look at the demo, not to copy again', () => {
  assert.equal(
    copiesNotLinkedText(new LinkTakenError(null)),
    'Copied, but the demo does not use your copies yet. The demo was changed somewhere else. Reload the page to see how it is now.'
  );
});

test('copying tells which copies it made, and then the photos they were given', async () => {
  const withPhoto = DEMO_RECIPES.slice(0, 2);
  const told = [];
  const onCopies = (copies) => told.push(copies);
  let stored = [];
  const api = async (url, init) => {
    const { pathname } = new URL(url, 'http://localhost');
    if (pathname.endsWith('/photo')) {
      const id = pathname.split('/').at(-2);
      return json(200, { ...stored.find((one) => one.id === id), photo: id === 'new-0' ? PHOTO : COPIED });
    }
    stored = JSON.parse(init.body).recipes.map((one, i) => ({ ...one, id: `new-${i}`, userId: 'u1' }));
    return json(200, { importedCount: stored.length, recipes: stored, etags: {} });
  };
  const deps = { getToken: async () => 'token', retry: { fetch: api, sleep: async () => undefined, random: () => 0 } };
  restores.unshift(replaceApiDependenciesForTests(deps), replacePhotoDependenciesForTests(deps));
  const versions = new RecipeVersions();
  const recipeChanges = new RecipeChanges();
  const listed = DEMO_RECIPES.slice(2).map((one) => ({ ...one, userId: 'u1' }));
  const readForRefresh = async (use) => {
    use({ recipes: listed, storage: 'cosmos', etags: new Map() }, new Set(listed.map(({ id }) => id)));
    return { outcome: 'done' };
  };
  const { result } = renderHook(() => {
    const [all, setRecipes] = useState(listed);
    const readPhoto = () => photoToBase64(jpegOf());
    return useAddBuiltIns({
      recipes: all, storageMode: 'cosmos', setRecipes, versions, say: () => undefined, readPhoto, readForRefresh, onCopies,
      changes: () => recipeChanges,
    });
  });
  await act(async () => result.current.add());
  const copies = withPhoto.map(({ id }, i) => ({ builtInId: id, recipeId: `new-${i}` }));
  assert.deepEqual(told, [copies, copies.map((one, i) => ({ ...one, copiedPhoto: i === 0 ? PHOTO : COPIED }))]);
});

test('a copy that the owner has renamed is not copied a second time, and one whose copy is gone is', async () => {
  // Every other recipe of the app is there by its name.
  const rest = DEMO_RECIPES.filter(({ id }) => id !== S).map(({ title }, i) => own(`own-${i}`, { title }));
  recipes = [...rest, copy({ title: 'Renamed' })];
  builtIns = [linked()];
  let asked = 0;
  refuse = (line) => {
    if (!line.startsWith('POST')) return undefined;
    asked += 1;
    return json(422, { error: 'Full.' });
  };
  const page = await open();
  const readForRefresh = async (apply) => {
    apply({ recipes, etags: new Map() }, new Set(recipes.map(({ id }) => id)));
    return { outcome: 'done' };
  };
  await act(async () => page.hook.rerender({ readForRefresh }));
  await page.press((demo) => demo.copy());
  await page.press((demo) => demo.copy(S));
  assert.equal(asked, 0);
  assert.equal(page.hook.result.current.adding.note, 'Nothing was missing, so nothing was copied.');
  recipes = rest;
  builtIns = [linked({ recipeId: 'gone' })];
  cleanup();
  const later = await open();
  await act(async () => later.hook.rerender({ readForRefresh }));
  await later.press((demo) => demo.copy(S));
  assert.equal(asked, 1);
});
