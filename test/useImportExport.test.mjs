// useImportExport in a DOM, through the real import request: a backup holding http links, saved
// before the https-only rule, is imported without them instead of being refused whole.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useImportExport } from '../src/hooks/useImportExport.ts';

let restoreApi = () => undefined;

afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
});

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Routes the API's fetch to `respond` and records each request body. */
function fakeServer(respond) {
  const bodies = [];
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: (url, init) => {
        bodies.push(JSON.parse(init.body));
        return respond(url, init);
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  });
  return bodies;
}

function renderImport() {
  const notes = [];
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState([]);
    const [versions] = useState(() => new RecipeVersions());
    const hook = useImportExport({
      recipes,
      storageMode: 'cosmos',
      captureSession: () => () => true,
      notify: (message) => notes.push(message),
      setRecipes,
      versions,
    });
    return { hook, recipes };
  });
  return { result, notes };
}

/** The change event of a file input that picked a file holding `json`. */
const picked = (json) => ({ target: { value: 'backup.json', files: [{ text: async () => json }] } });

const imported = (id, title) => ({
  id,
  userId: 'u1',
  title,
  tags: [],
  ingredients: [],
  steps: [],
  createdAt: '2026-12-21T00:00:00Z',
  updatedAt: '2026-12-21T00:00:00Z',
});

test('import sends no http links, keeps https ones, and says how many were left out', async () => {
  const bodies = fakeServer(() =>
    jsonResponse({ importedCount: 2, recipes: [imported('a', 'Old'), imported('b', 'New')], etags: {} })
  );
  const { result, notes } = renderImport();
  const backup = [
    { title: 'Old', imageUrl: 'http://example.com/old.jpg', sourceUrl: 'http://example.com/old' },
    { title: 'New', imageUrl: 'https://example.com/new.jpg' },
  ];

  await act(() => result.current.hook.handleImportFile(picked(JSON.stringify(backup))));

  assert.equal(bodies.length, 1);
  const sent = JSON.stringify(bodies[0]);
  assert.equal(sent.includes('http://'), false);
  assert.equal(sent.includes('https://example.com/new.jpg'), true);
  assert.deepEqual(result.current.recipes.map((r) => r.id), ['a', 'b']);
  assert.deepEqual(notes, ['Imported 2 recipes - 2 http links were left out (links must be https)']);
});

test('links of an untitled entry, which the import skips, are not counted', async () => {
  fakeServer(() => jsonResponse({ importedCount: 1, recipes: [imported('a', 'Kept')], etags: {} }));
  const { result, notes } = renderImport();
  const backup = [
    { title: 'Kept', imageUrl: 'http://example.com/kept.jpg' },
    { title: '  ', imageUrl: 'http://example.com/skipped.jpg' },
  ];

  await act(() => result.current.hook.handleImportFile(picked(JSON.stringify(backup))));

  assert.deepEqual(notes, ['Imported 1 recipe - 1 http link was left out (links must be https)']);
});

test('an import with no http links says nothing about links', async () => {
  fakeServer(() => jsonResponse({ importedCount: 1, recipes: [imported('a', 'New')], etags: {} }));
  const { result, notes } = renderImport();

  await act(() =>
    result.current.hook.handleImportFile(picked(JSON.stringify({ recipes: [{ title: 'New', sourceUrl: 'https://example.com/n' }] })))
  );

  assert.deepEqual(notes, ['Imported 1 recipe']);
});
