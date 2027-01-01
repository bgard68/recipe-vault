// "Copy all to my recipes" on the "Manage demo" page: about 30 recipes and their photos, against an API that
// saves like the real one. Pressing again must add only what is still missing, whatever went wrong
// before, and nothing may be sent in the next person's session.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, configure, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { SAMPLE_PHOTOS } from '../src/data/samplePhotos.ts';
import { useAddBuiltIns } from '../src/hooks/useAddBuiltIns.ts';
import { photoToBase64 } from '../src/utils/backupPhotos.ts';
import { RecipeChanges } from '../src/utils/recipeChanges.ts';
import { hasUnansweredWrite } from '../src/utils/writesInFlight.ts';
import { jpegOf } from './support/photos.mjs';

// On a busy machine reading all the photos can take longer than the usual second. Only a failing test waits this long.
configure({ asyncUtilTimeout: 20_000 });

const PHOTO = 'aaaaaaaaaaaaaaaa';
const WITH_PHOTO = DEMO_RECIPES.filter(({ id }) => SAMPLE_PHOTOS[id]);

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ETag: '"v1"' } });

const realError = console.error;
/** What the API holds, and its answers by key, as the real one repeats them. */
let stored;
let byKey;
let imports;
let uploads;
/** Set to replace or hold an answer after its work is done: (kind, id) => Response | Promise | undefined. */
let answer;
let said;
let restores;
/** Set to make the read of the owner's recipes fail. */
let readFails;

async function api(url, init) {
  const { pathname } = new URL(url, 'http://localhost');
  if (pathname.endsWith('/photo')) {
    const id = pathname.split('/').at(-2);
    uploads.push(id);
    const refused = await answer('photo', id);
    if (refused) return refused;
    stored = stored.map((r) => (r.id === id ? { ...r, photo: PHOTO } : r));
    return json(200, stored.find((r) => r.id === id));
  }
  const key = new Headers(init.headers).get('Idempotency-Key');
  imports.push({ key, count: JSON.parse(init.body).recipes.length });
  if (!byKey.has(key)) {
    const made = JSON.parse(init.body).recipes.map((r, i) => ({ ...r, id: `new-${stored.length + i}`, userId: 'u1' }));
    byKey.set(key, made);
    stored = [...made, ...stored];
  }
  return (await answer('import')) ?? json(200, { importedCount: 1, recipes: byKey.get(key), etags: {} });
}

beforeEach(() => {
  stored = [];
  byKey = new Map();
  imports = [];
  uploads = [];
  answer = () => undefined;
  said = [];
  readFails = false;
  console.error = () => undefined; // The failures scripted here are logged by design.
  const deps = { getToken: async () => 'token', retry: { fetch: api, sleep: async () => undefined, random: () => 0 } };
  restores = [replaceApiDependenciesForTests(deps), replacePhotoDependenciesForTests(deps)];
  setCurrentSession({ userId: 'u1', provider: 'entra-external-id', storage: 'cosmos' });
});
afterEach(() => {
  cleanup();
  for (const restore of restores) restore();
  setCurrentSession(null);
  console.error = realError;
});

/** The hook over a list of its own. `readPhoto` stands for the app's files and the canvas. */
function open(listed = [], readPhoto = () => photoToBase64(jpegOf()), onCopies = undefined) {
  const versions = new RecipeVersions();
  const recipeChanges = new RecipeChanges();
  const changes = () => recipeChanges;
  stored = [...listed, ...stored];
  const readForRefresh = async (use) => {
    if (readFails) return { outcome: 'failed', error: new TypeError('Failed to fetch') };
    use({ recipes: stored, storage: 'cosmos', etags: new Map() }, new Set(listed.map(({ id }) => id)));
    return { outcome: 'done' };
  };
  return renderHook(() => {
    const [recipes, setRecipes] = useState(listed);
    const say = (text) => said.push(text);
    const options = { recipes, storageMode: 'cosmos', setRecipes, versions, changes, say, readPhoto, readForRefresh, onCopies };
    return { recipes, setRecipes, recipeChanges, ...useAddBuiltIns(options) };
  }).result;
}
const press = (hook, only) => act(() => hook.current.add(only));
const titles = (recipes) => recipes.map(({ title }) => title).sort();

test('it adds only the missing recipes, each with its photo, and a second press sends nothing', async () => {
  const [mine, ...others] = DEMO_RECIPES;
  const listed = [{ ...mine, id: 'own', title: ` ${mine.title.toUpperCase()} `, steps: ['my own way'] }];
  const hook = open(listed);
  await act(async () => {
    // Two presses before the first has rendered.
    await Promise.all([hook.current.add(), hook.current.add()]);
  });
  assert.deepEqual(imports.map(({ count }) => count), [others.length], 'one request, within the import limit');
  assert.deepEqual(titles(hook.current.recipes), titles([...listed, ...others]));
  assert.equal(uploads.length, WITH_PHOTO.filter((r) => r !== mine).length);
  assert.ok(hook.current.recipes.every(({ rating, favorite, id }) => id === 'own' || (rating === 0 && !favorite)));
  assert.match(said.at(-1), new RegExp(`^${others.length} recipes copied\\.$`));

  const before = uploads.length;
  await press(hook);
  assert.equal(imports.length, 1);
  assert.equal(uploads.length, before);
  assert.match(said.at(-1), /nothing was copied/);
});

test('a photo that the owner gives a copy while the others are sent stays, and is not taken for the app\'s', async () => {
  const OWN = 'bbbbbbbbbbbbbbbb';
  const told = [];
  let release;
  answer = (kind) =>
    kind === 'photo' && uploads.length === 1 ? new Promise((resolve) => (release = () => resolve(undefined))) : undefined;
  const hook = open([], undefined, (copies) => told.push(copies));
  let run;
  await act(async () => {
    run = hook.current.add();
  });
  await waitFor(() => assert.ok(release));
  const mine = hook.current.recipes.find(({ id, title }) => id !== uploads[0] && WITH_PHOTO.some((r) => r.title === title));
  await act(async () => hook.current.setRecipes((all) => all.map((r) => (r.id === mine.id ? { ...r, photo: OWN } : r))));
  await act(async () => {
    release();
    await run;
  });

  assert.ok(!uploads.includes(mine.id), 'nothing is sent over it');
  assert.equal(uploads.length, WITH_PHOTO.length - 1);
  assert.equal(hook.current.recipes.find(({ id }) => id === mine.id).photo, OWN);
  const withPhoto = told.at(-1);
  assert.equal(withPhoto.length, WITH_PHOTO.length - 1);
  assert.ok(withPhoto.every(({ recipeId, copiedPhoto }) => recipeId !== mine.id && copiedPhoto === PHOTO));
  assert.match(said.at(-1), new RegExp(`^${DEMO_RECIPES.length} recipes copied\\.$`));
});

test('nothing is sent over a photo that the owner is still saving, which the list does not show yet', async () => {
  let release;
  answer = (kind) =>
    kind === 'photo' && uploads.length === 1 ? new Promise((resolve) => (release = () => resolve(undefined))) : undefined;
  const hook = open();
  let run;
  await act(async () => {
    run = hook.current.add();
  });
  await waitFor(() => assert.ok(release));
  const mine = hook.current.recipes.find(({ id, title }) => id !== uploads[0] && WITH_PHOTO.some((r) => r.title === title));
  let saved;
  const save = hook.current.recipeChanges.during(mine.id, () => new Promise((resolve) => (saved = resolve)));
  await act(async () => {
    release();
    await run;
  });
  saved();
  await save;

  assert.ok(!uploads.includes(mine.id));
  assert.equal(uploads.length, WITH_PHOTO.length - 1);
});

test('when no photo was missing any more in the end, that is said', async () => {
  const [sample] = WITH_PHOTO;
  const older = { ...sample, id: 'mine', userId: 'u1' };
  const others = DEMO_RECIPES.filter(({ id }) => id !== sample.id).map((r, i) => ({ ...r, id: `o-${i}`, photo: PHOTO }));
  let give;
  const hook = open([older, ...others], () => {
    give();
    return photoToBase64(jpegOf());
  });
  give = () => void hook.current.recipeChanges.during('mine', async () => undefined);
  await press(hook);
  assert.deepEqual(uploads, []);
  assert.equal(said.at(-1), 'No photo was missing any more, so none was added.');
});

test('when the answer was lost, pressing again repeats the same request, so nothing is saved twice', async () => {
  const hook = open();
  answer = (kind) => (kind === 'import' ? json(503, { error: 'Try later' }) : undefined);
  await press(hook);
  assert.match(said.at(-1), /^0 of \d+ recipes copied\..*Press again/);
  assert.equal(hook.current.recipes.length, 0);
  assert.equal(uploads.length, 0);

  answer = () => undefined;
  await press(hook);
  assert.equal(new Set(imports.map(({ key }) => key)).size, 1);
  assert.equal(stored.length, DEMO_RECIPES.length);
  assert.equal(hook.current.recipes.length, DEMO_RECIPES.length);
});

test('after a photo failed, it is named, and pressing again adds only that photo', async () => {
  const [bad] = WITH_PHOTO;
  let fails = true;
  const hook = open([], async ({ id }) => {
    if (id === bad.id && fails) throw new TypeError('Failed to fetch');
    return await photoToBase64(jpegOf());
  });
  await press(hook);
  assert.match(said.at(-1), /recipes copied\..*1 photo was not added/);
  assert.ok(said.at(-1).includes(bad.title));

  fails = false;
  uploads = [];
  await press(hook);
  assert.equal(imports.length, 1, 'the recipes are not sent again');
  assert.deepEqual(uploads, [stored.find(({ title }) => title === bad.title).id]);
});

test('recipes added on another device since this list was read are not added again', async () => {
  const hook = open();
  stored = DEMO_RECIPES.map((r, i) => ({ ...r, id: `there-${i}`, photo: PHOTO }));
  await press(hook);
  assert.deepEqual(imports, []);
  assert.deepEqual(uploads, []);
  assert.match(said.at(-1), /nothing was copied/);
  assert.equal(hook.current.recipes.length, DEMO_RECIPES.length, 'they are in the list now');
});

test('when the recipes cannot be read again, nothing is added', async () => {
  const hook = open();
  readFails = true;
  await press(hook);
  assert.deepEqual(imports, []);
  assert.match(said.at(-1), /could not be read.*nothing was copied/i);
});

test('what an unclear request did save is not counted or sent again', async () => {
  const hook = open();
  answer = (kind) => (kind === 'import' ? json(503, { error: 'Try later' }) : undefined);
  await press(hook);
  answer = () => undefined;
  const [first] = DEMO_RECIPES;
  stored = stored.filter(({ title }) => title !== first.title);
  const before = imports.length;
  await press(hook, first);
  assert.deepEqual(imports.slice(before).map(({ count }) => count), [1]);
  assert.match(said.at(-1), new RegExp(`"${first.title}" copied`));
});

test('repeating an unclear request for one recipe says that the others came with it', async () => {
  const hook = open();
  answer = (kind) => {
    if (kind !== 'import') return undefined;
    // It never got as far as saving anything.
    stored = [];
    byKey.clear();
    return json(503, { error: 'Try later' });
  };
  await press(hook);
  answer = () => undefined;
  await press(hook, DEMO_RECIPES[0]);
  assert.equal(new Set(imports.map(({ key }) => key)).size, 1);
  const others = DEMO_RECIPES.length - 1;
  assert.match(said.at(-1), new RegExp(`copied\\. .*earlier.*${others} other`));
});

test('at the recipe limit it does not say to press again', async () => {
  answer = (kind) => (kind === 'import' ? json(422, { error: 'You can have at most 1000 recipes.' }) : undefined);
  const hook = open();
  await press(hook);
  assert.match(said.at(-1), /at most 1000 recipes/);
  assert.doesNotMatch(said.at(-1), /Press again/);
});

test('after all recipes were deleted, an unclear request is not repeated', async () => {
  const hook = open();
  answer = (kind) => (kind === 'import' ? json(503, { error: 'Try later' }) : undefined);
  await press(hook);
  stored = [];
  act(() => hook.current.forgetSubmissions());
  answer = () => undefined;
  await press(hook);
  assert.equal(new Set(imports.map(({ key }) => key)).size, 2);
  assert.equal(hook.current.recipes.length, DEMO_RECIPES.length);
});

test('with the service down, no photo is tried', async () => {
  const [one] = WITH_PHOTO;
  const copy = { ...one, id: 'own', userId: 'u1', rating: 0, favorite: false };
  answer = () => json(503, { error: 'Try later' });
  const hook = open([copy]);
  await press(hook);
  assert.ok(imports.length > 0);
  assert.deepEqual(uploads, []);
});

test('no more room for photos is said, with the recipes that are in', async () => {
  answer = (kind) => (kind === 'photo' && uploads.length > 2 ? json(422, { error: 'Too many photos.' }) : undefined);
  const hook = open();
  await press(hook);
  assert.match(said.at(-1), /^\d+ recipes copied\. 2 photos added\..*There is no room for more/);
  assert.equal(uploads.length, 3, 'the rest is not tried');
});

test('one recipe is added alone, and delete-all waits for it between two requests too', async () => {
  const [one] = WITH_PHOTO;
  const waits = [];
  // Read between the import and the upload, when no request is unanswered.
  const hook = open([], () => {
    waits.push(hasUnansweredWrite('u1'));
    return photoToBase64(jpegOf());
  });
  await press(hook, one);
  assert.deepEqual(titles(hook.current.recipes), [one.title]);
  assert.deepEqual(waits, [true]);
  assert.equal(hasUnansweredWrite('u1'), false);
});

test('once the session has ended, no photo is sent and nothing is said or listed', async () => {
  let release;
  answer = () => new Promise((resolve) => (release = () => resolve(undefined)));
  const hook = open();
  let run;
  await act(async () => {
    run = hook.current.add();
  });
  await waitFor(() => assert.ok(release));
  const before = said.length;
  setCurrentSession({ userId: 'u2', provider: 'entra-external-id', storage: 'cosmos' });
  await act(async () => {
    release();
    await run;
  });
  assert.equal(uploads.length, 0);
  assert.equal(said.length, before);
  assert.equal(hook.current.recipes.length, 0);
});

test('while it copies, the count goes from the first recipe to the last, never back and never past it', async () => {
  const seen = [];
  const hook = open();
  let release = null;
  answer = (kind) => (kind === 'photo' ? new Promise((resolve) => (release = () => resolve(undefined))) : undefined);
  let run;
  await act(async () => {
    run = hook.current.add();
  });
  for (let i = 0; i < WITH_PHOTO.length; i += 1) {
    // Not with waitFor, which looks only every 50 ms: over all photos that is seconds.
    for (let turn = 0; !release && turn < 1000; turn += 1) {
      await act(async () => new Promise((resolve) => setImmediate(resolve)));
    }
    assert.ok(release, 'the next photo is sent');
    seen.push(hook.current.progress);
    const next = release;
    release = null;
    await act(async () => next());
  }
  await act(() => run);
  const counts = seen.map((text) => Number(/^Copying (\d+) of (\d+)…$/.exec(text)?.[1]));
  assert.deepEqual(counts, [...counts].sort((a, b) => a - b));
  assert.ok(counts[0] >= 1 && counts.at(-1) === DEMO_RECIPES.length, seen.join(' '));
  assert.equal(hook.current.progress, null);
});
