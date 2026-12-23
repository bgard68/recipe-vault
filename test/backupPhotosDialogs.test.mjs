// Exporting and importing recipes with the user's own pictures, through the hooks and dialogs as App
// wires them and the real API client, against a scripted service.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { forgetKeptPhotos, keepPhoto } from '../src/api/photoStore.ts';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { BackupPhotosDialog } from '../src/components/BackupPhotosDialog.tsx';
import { ImportRepeatsDialog } from '../src/components/ImportRepeatsDialog.tsx';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { useImportExport } from '../src/hooks/useImportExport.ts';
import { useImportRepeats } from '../src/hooks/useImportRepeats.ts';
import { backupText } from '../src/utils/backupPhotos.ts';
import { BACKUP_TOO_BIG } from '../src/utils/photoMessages.ts';

const [SHAKSHUKA, PASTA] = INITIAL_RECIPES;
const jpeg = (n) => Uint8Array.from([0xff, 0xd8, 0xff, n]);
const base64 = (n) => Buffer.from(jpeg(n)).toString('base64');
const nameOf = (n) => n.toString(16).padStart(16, '0');
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const down = () => json(503, { error: 'Down.' });
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = () => act(turn);
/** Set by show(). */
let renderAgain;

/**
 * Waits until `check` passes, and still passes a turn later. Not Testing Library's waitFor: that one looks
 * as soon as the page changes, and on a busy PC that is before React has run the effects of the change,
 * such as moving the focus. Rendering again inside act() makes React finish all it has begun, so what
 * `check` sees never depends on how fast the PC is. The time limit is only for a test that hangs.
 */
async function waitFor(check) {
  const deadline = Date.now() + 10_000;
  for (let passed = 0; passed < 2; ) {
    await act(async () => {
      await turn();
      renderAgain();
    });
    try {
      check();
      passed += 1;
    } catch (error) {
      // Not yet: it is tried again, and thrown once the time is up.
      if (Date.now() > deadline) throw error;
      passed = 0;
    }
  }
}

const originalError = console.error;
const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
let savedFiles;
let undo;

beforeEach(() => {
  console.error = () => undefined; // Failures are logged by design.
  savedFiles = [];
  undo = [];
  URL.createObjectURL = (blob) => (savedFiles.push(blob), 'blob:backup');
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = () => undefined;
  setCurrentSession({ userId: 'alice', provider: 'entra-external-id', storage: 'cosmos' });
});
afterEach(async () => {
  cleanup();
  for (const restore of undo) restore();
  setCurrentSession(null);
  await forgetKeptPhotos();
  Object.assign(URL, { createObjectURL: originals.create, revokeObjectURL: originals.revoke });
  HTMLAnchorElement.prototype.click = originals.click;
  console.error = originalError;
});

/** The service. `answer({ method, id })` may answer a picture request first, with a Response or a promise. */
function service({ answer = () => undefined, imports = () => undefined, listed = [] } = {}) {
  const state = { calls: [], photos: new Map() };
  const stored = new Map(listed.map((r) => [r.id, r]));
  let made = 0;
  const retry = { sleep: async () => undefined, random: () => 0 };
  undo.push(
    replaceApiDependenciesForTests({
      getToken: async () => 'token',
      retry: {
        ...retry,
        fetch: async (_url, init) => {
          const { recipes } = JSON.parse(init.body);
          state.calls.push(`import ${recipes.length}`);
          const refused = imports();
          if (refused) return refused;
          const created = recipes.map((r) => ({ ...r, id: `id${(made += 1)}` }));
          for (const r of created) stored.set(r.id, r);
          return json(201, { recipes: created, etags: {} });
        },
      },
    }),
    replacePhotoDependenciesForTests({
      getToken: async () => 'token',
      retry: {
        ...retry,
        fetch: async (url, init) => {
          const id = /recipes\/([^/]+)\/photo$/.exec(url)[1];
          state.calls.push(`${init.method} ${id}`);
          const early = await answer({ method: init.method, id, signal: init.signal });
          if (early) return early;
          if (init.method === 'GET') {
            return new Response(jpeg(Number(id)), { headers: { 'Content-Type': 'image/jpeg', ETag: `"${nameOf(Number(id))}"` } });
          }
          const bytes = new Uint8Array(await init.body.arrayBuffer());
          state.photos.set(id, bytes);
          return json(200, { ...stored.get(id), photo: nameOf(bytes[3]) }, { ETag: `"v-${id}"` });
        },
      },
    })
  );
  return state;
}

function show(initial = []) {
  const view = { notes: [], generation: 0 };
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
    Object.assign(view, { recipes, versions, hook });
    return h(
      'div',
      null,
      h('button', { onClick: hook.handleExport }, 'Export'),
      h('button', { disabled: hook.importing }, 'Import'),
      h(ImportRepeatsDialog, { repeats }),
      h(BackupPhotosDialog, { backup: hook.photoBackup })
    );
  }
  const { rerender } = render(h(Harness));
  renderAgain = () => rerender(h(Harness));
  const pickFile = (file) => {
    screen.getByRole('button', { name: 'Import' }).focus();
    act(() => void view.hook.handleImportFile({ target: { value: 'x', files: [file] } }));
  };
  const pick = (text) => pickFile({ size: text.length, text: async () => text });
  const signOut = () =>
    act(async () => {
      view.generation += 1;
      setCurrentSession(null);
      rerender(h(Harness));
    });
  return Object.assign(view, { pick, pickFile, signOut });
}

const press = (name) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const dialog = (name) => waitFor(() => screen.getByRole('dialog', { name }));
const isOpen = () => screen.queryByRole('dialog') !== null;
const words = () => document.getElementById('photo-transfer-text').textContent;
const focused = () => document.activeElement.textContent;
const photoRecipe = (n) => ({ ...PASTA, id: String(n), title: `R${n}`, photo: nameOf(n) });
/** A backup of new recipes "New 0", "New 1", ... with a picture each. */
const backupOf = (count) =>
  backupText(
    Array.from({ length: count }, (_, i) => ({ ...PASTA, title: `New ${i}` })),
    new Map(Array.from({ length: count }, (_, i) => [i, base64(i + 1)]))
  );
const leavingIsAsked = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test('without pictures, Export saves the file at once', async () => {
  const { calls } = service();
  const view = show([SHAKSHUKA, PASTA]);
  await press('Export');
  assert.equal(isOpen(), false);
  assert.deepEqual([view.notes, calls], [['Exported 2 recipes'], []]);
  assert.deepEqual(JSON.parse(await savedFiles[0].text()), { version: 2, recipes: [SHAKSHUKA, PASTA], photos: [] });
});

test('with pictures, the file is saved only by "Save file", and a picture on this device is not downloaded', async () => {
  const { calls } = service();
  await keepPhoto({ userId: 'alice', recipeId: '1', photo: nameOf(1) }, new Blob([jpeg(1)]), () => true);
  const view = show([PASTA, photoRecipe(1), photoRecipe(2)]);
  await press('Export');
  await dialog('Your backup is ready');
  assert.equal(words(), 'All 2 photos are ready. Save the file now.');
  assert.equal(focused(), 'Save file');
  assert.deepEqual([savedFiles.length, view.notes, calls], [0, [], ['GET 2']]);

  await press('Save file');
  assert.equal(isOpen(), false);
  assert.deepEqual(view.notes, ['Exported 3 recipes and 2 photos']);
  const { recipes, photos } = JSON.parse(await savedFiles[0].text());
  assert.equal(recipes.some((r) => 'photo' in r), false);
  assert.deepEqual(photos.map((p) => [p.recipe, p.data]), [[1, base64(1)], [2, base64(2)]]);
});

test('an export that misses pictures says how many: "Try again" asks for those only, or it saves without them', async () => {
  let broken = true;
  const { calls } = service({ answer: ({ id }) => (broken && id === '2' ? json(404, { error: 'No photo.' }) : undefined) });
  const view = show([photoRecipe(1), photoRecipe(2)]);
  await press('Export');
  await waitFor(() => assert.equal(words(), '1 of 2 photos are ready.'));
  assert.equal(focused(), 'Try again');
  assert.ok(screen.getByRole('button', { name: 'Save without 1 photo' }));

  calls.length = 0;
  await press('Try again');
  await waitFor(() => assert.equal(focused(), 'Try again'));
  assert.deepEqual(calls, ['GET 2']);

  await press('Save without 1 photo');
  assert.deepEqual(view.notes, ['Exported 2 recipes and 1 photo']);
  assert.equal(JSON.parse(await savedFiles[0].text()).photos.length, 1);

  broken = false;
  await press('Export');
  await dialog('Your backup is ready');
});

for (const how of ['Cancel', 'Escape', 'sign-out']) {
  test(`${how} ends an export while it waits for a picture: nothing is saved or said`, async () => {
    let aborted = false;
    service({
      answer: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(signal.reason);
          })
        ),
    });
    const view = show([photoRecipe(1)]);
    await press('Export');
    await dialog('Getting your photos');
    assert.equal(focused(), 'Cancel');
    // A click beside the window does not.
    fireEvent.click(screen.getByRole('dialog'));
    assert.equal(isOpen(), true);

    if (how === 'Cancel') await press('Cancel');
    else if (how === 'Escape') await act(async () => void fireEvent.keyDown(document, { key: 'Escape' }));
    else await view.signOut();
    await settle();
    assert.deepEqual([isOpen(), aborted, savedFiles.length, view.notes], [false, true, 0, []]);
  });
}

test('a finished export that waits for "Save file" goes with the session', async () => {
  service();
  const view = show([photoRecipe(1)]);
  await press('Export');
  await dialog('Your backup is ready');
  await view.signOut();
  assert.deepEqual([isOpen(), savedFiles.length], [false, 0]);
});

test('an import sends the recipes first, then each picture as it is in the file, and shows them', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  undo.push(release); // Uploads go one at a time: one still held would hold up the next tests.
  const server = service({ answer: ({ id }) => (id === 'id2' ? held.then(() => undefined) : undefined) });
  const view = show();
  view.pick(backupOf(3));
  await dialog('Adding your photos');
  await waitFor(() => assert.equal(document.querySelector('progress').value, 1));
  assert.equal(focused(), 'Stop');
  assert.equal(view.hook.importing, true, 'delete-all waits for it');
  assert.equal(leavingIsAsked(), true);
  assert.deepEqual(view.notes, []);

  release();
  await waitFor(() => assert.equal(view.hook.importing, false));
  assert.deepEqual(server.calls, ['import 3', 'PUT id1', 'PUT id2', 'PUT id3']);
  assert.deepEqual([...server.photos.values()], [jpeg(1), jpeg(2), jpeg(3)]);
  assert.deepEqual(view.recipes.map((r) => r.photo), [nameOf(1), nameOf(2), nameOf(3)]);
  assert.equal(view.versions.get('id2'), '"v-id2"', 'the next edit is not refused');
  assert.deepEqual([isOpen(), leavingIsAsked()], [false, false]);
  assert.deepEqual(view.notes, ['Imported 3 recipes. 3 photos added.']);
  assert.equal(focused(), 'Import');
});

test('pictures that were not added are named, and "Try again" sends only them', async () => {
  let broken = true;
  const server = service({ answer: ({ id }) => (broken && id !== 'id1' ? down() : undefined) });
  const view = show();
  view.pick(backupOf(3));
  await dialog('Some photos were not added');
  assert.equal(words(), 'Imported 3 recipes. 1 photo added. 2 photos were not added: "New 1", "New 2". Down.');
  assert.equal(focused(), 'Try again');
  assert.deepEqual(server.calls, ['import 3', 'PUT id1', 'PUT id2', 'PUT id2', 'PUT id2'], 'not once more for the third');
  assert.deepEqual([view.hook.importing, view.notes], [false, []]);

  broken = false;
  server.calls.length = 0;
  await press('Try again');
  await waitFor(() => assert.equal(isOpen(), false));
  assert.deepEqual(server.calls, ['PUT id2', 'PUT id3']);
  assert.deepEqual(view.notes, ['Imported 3 recipes. 3 photos added.']);
  await waitFor(() => assert.equal(focused(), 'Import'));
});

test('a picture the service refuses cannot be tried again, and Close gives the focus back', async () => {
  service({ answer: ({ id }) => (id === 'id1' ? json(400, { error: 'Not a photo.' }) : undefined) });
  const view = show();
  view.pick(backupOf(2));
  await dialog('Some photos were not added');
  assert.equal(words(), 'Imported 2 recipes. 1 photo added. 1 photo was not added: "New 0".');
  assert.equal(screen.queryByRole('button', { name: 'Try again' }) === null, true);
  assert.equal(focused(), 'Close');
  await press('Close');
  assert.deepEqual([isOpen(), focused(), view.notes], [false, 'Import', []]);
});

test('hostile pictures in a file cost no recipe, and are counted', async () => {
  const server = service();
  const view = show();
  const file = JSON.parse(backupOf(2));
  file.photos = [{ recipe: '__proto__' }, { ...file.photos[0], data: '<script>' }, null, { ...file.photos[1], type: 'text/html' }];
  view.pick(JSON.stringify(file));
  await dialog('Some photos were not added');
  assert.equal(words(), 'Imported 2 recipes. 4 photos in the file could not be used.');
  assert.deepEqual([server.calls, view.recipes.length], [['import 2'], 2]);
});

test('Stop keeps what is in and offers the rest', async () => {
  const server = service({
    answer: ({ id, signal }) =>
      id === 'id2' && new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  });
  const view = show();
  view.pick(backupOf(3));
  await waitFor(() => assert.deepEqual(server.calls.at(-1), 'PUT id2'));
  view.versions.set('id2', '"old"');
  await press('Stop');
  await dialog('Some photos were not added');
  assert.equal(words(), 'Imported 3 recipes. 1 photo added. 2 photos were not added: "New 1", "New 2".');
  assert.equal(view.versions.get('id2'), undefined, 'the stopped upload may have been saved, with a new version');
  assert.deepEqual([server.calls.includes('PUT id3'), view.hook.importing], [false, false]);
});

test('sign-out while pictures are sent stops them and shows nothing', async () => {
  const server = service({
    answer: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  });
  const view = show();
  view.pick(backupOf(3));
  await waitFor(() => assert.equal(server.calls.at(-1), 'PUT id1'));
  await view.signOut();
  await settle();
  assert.deepEqual([server.calls, isOpen(), view.notes, view.hook.importing], [['import 3', 'PUT id1'], false, [], false]);
});

test('no picture is sent for the next person who signs in, also before the app has rendered the change', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  undo.push(release);
  const server = service({ answer: ({ id }) => (id === 'id1' ? held.then(() => undefined) : undefined) });
  const view = show();
  view.pick(backupOf(3));
  await waitFor(() => assert.equal(server.calls.at(-1), 'PUT id1'));

  // No render from here on: a render is what aborts the import.
  view.generation += 1;
  setCurrentSession({ userId: 'bob', provider: 'entra-external-id', storage: 'cosmos' });
  release();
  for (let i = 0; i < 20; i += 1) await settle();
  assert.deepEqual(server.calls, ['import 3', 'PUT id1']);
  assert.deepEqual(view.notes, []);
});

test('the message about missing pictures goes with the session', async () => {
  service({ answer: down });
  const view = show();
  view.pick(backupOf(1));
  await dialog('Some photos were not added');
  await view.signOut();
  assert.equal(isOpen(), false);
});

test('when the recipes fail because the service is down, no picture is tried', async () => {
  let number = 0;
  const server = service({ imports: () => ((number += 1) > 1 ? down() : undefined) });
  const view = show();
  view.pick(backupText([...Array.from({ length: 101 }, (_, i) => ({ ...PASTA, title: `N${i}` }))], new Map([[0, base64(1)]])));
  await dialog('Some photos were not added');
  assert.match(words(), /^Imported 100 of 101 recipes\..* 1 photo was not added: "N0"\.$/);
  assert.equal(server.calls.some((call) => call.startsWith('PUT')), false);
});

test('a file over 64 MB is refused without being read', async () => {
  service();
  const view = show();
  let read = 0;
  const file = (size) => ({ size, text: async () => ((read += 1), '[]') });
  view.pickFile(file(64 * 1024 * 1024 + 1));
  await waitFor(() => assert.deepEqual(view.notes, [BACKUP_TOO_BIG]));
  assert.equal(read, 0);
  view.pickFile(file(64 * 1024 * 1024));
  await waitFor(() => assert.equal(read, 1));
});

test('recipes already in the list without a picture get it from the file, with or without new ones', async () => {
  const listed = [SHAKSHUKA, { ...PASTA, photo: nameOf(9) }];
  const server = service({ listed });
  const view = show(listed);
  const photos = new Map([[0, base64(1)], [1, base64(2)]]);
  view.pick(backupText([SHAKSHUKA, PASTA], photos));
  await dialog('Already in your list');
  assert.equal(document.getElementById('import-repeats-description').textContent, 'All 2 recipes in this file are already in your list.');
  assert.ok(screen.getByText('One recipe in your list is missing its photo. This file has it.'));
  await press('Add 1 photo');
  await waitFor(() => assert.deepEqual(view.notes, ['1 photo added.']));
  assert.deepEqual(server.calls, [`PUT ${SHAKSHUKA.id}`], 'no recipe is sent, and no picture replaced');

  view.notes.length = 0;
  view.pick(backupText([SHAKSHUKA, PASTA, { ...PASTA, title: 'Pie' }], photos));
  await dialog('Already in your list');
  assert.equal(screen.queryByRole('heading', { name: /missing photo/ }) === null, true, 'every listed recipe has one now');
  await press('Import 1 new recipe');
  await waitFor(() => assert.deepEqual(view.notes, ['Imported 1 recipe. 2 already in your list were skipped.']));
});
