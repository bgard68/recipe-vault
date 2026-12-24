// useImportExport against a scripted server that behaves as the real one does: it saves only the
// first 100 recipes of a request, refuses a body over 1 MiB, allows 10 imports a minute and
// replays a request whose Idempotency-Key it has completed. A big backup must still arrive whole.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { useImportExport } from '../src/hooks/useImportExport.ts';

const originalError = console.error;
let logged;
let restoreApi = () => undefined;

beforeEach(() => {
  logged = [];
  console.error = (...args) => logged.push(args);
});
afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
  console.error = originalError;
  localStorage.clear();
});

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/**
 * The import endpoint. `intercept(request)` may answer first (return a Response or throw), after
 * or instead of the save: request.save() saves and returns the normal answer. The clock moves only
 * when the client waits, by exactly as long as it waits.
 */
function importServer({ intercept = () => undefined, sleep, importsPerMinute = 10 } = {}) {
  const state = { requests: [], saved: [], waits: [], open: 0, mostOpen: 0 };
  const completed = new Map();
  let clock = 0;
  let windowStart = 0;
  let used = 0;

  const handle = async (_url, init) => {
    if (clock - windowStart >= 60_000) [windowStart, used] = [clock, 0];
    if (used >= importsPerMinute) {
      const retryAfter = Math.ceil((60_000 - (clock - windowStart)) / 1000);
      return json(429, { error: 'Too many requests.' }, { 'Retry-After': String(retryAfter) });
    }
    used += 1;
    if (Buffer.byteLength(init.body, 'utf8') > 1024 * 1024) return json(413, { error: 'Too large.' });
    const key = new Headers(init.headers).get('Idempotency-Key');
    const { recipes } = JSON.parse(init.body);
    const save = () => {
      if (!completed.has(key)) {
        const created = recipes.slice(0, 100).map((r) => ({ ...r, id: `id-${state.saved.push(r.title)}` }));
        completed.set(key, created);
      }
      return json(201, { importedCount: 0, recipes: completed.get(key), etags: {} });
    };
    const request = { key, recipes, save, number: state.requests.length + 1 };
    state.requests.push(request);
    return (await intercept(request)) ?? save();
  };

  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: async (url, init) => {
        state.open += 1;
        state.mostOpen = Math.max(state.mostOpen, state.open);
        try {
          await Promise.resolve();
          return await handle(url, init);
        } finally {
          state.open -= 1;
        }
      },
      sleep:
        sleep ??
        (async (ms) => {
          state.waits.push(ms);
          clock += ms;
        }),
      random: () => 0,
    },
  });
  return state;
}

function renderImport({ storageMode = 'cosmos' } = {}) {
  const notes = [];
  const session = { generation: 0 };
  const { result, rerender, unmount } = renderHook(() => {
    const [recipes, setRecipes] = useState([]);
    const [versions] = useState(() => new RecipeVersions());
    const hook = useImportExport({
      recipes,
      storageMode,
      captureSession: () => {
        const started = session.generation;
        return () => started === session.generation;
      },
      notify: (message) => notes.push(message),
      setRecipes,
      versions,
    });
    return { hook, recipes };
  });
  const pick = (backup) =>
    result.current.hook.handleImportFile({
      target: { value: 'backup.json', files: [{ text: async () => JSON.stringify(backup) }] },
    });
  return { result, notes, unmount, pick, changeSession: () => (session.generation += 1, rerender()) };
}

const backupOf = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ title: `R${i}`, ...extra }));
const titlesOf = (backup) => backup.map((r) => r.title).sort();
const keysOf = (requests) => requests.map((r) => r.key);
const ONLY_TOO_LARGE_HINT =
  'The others are in, and importing this file again would add them again: put only the too large ones, made smaller, in a new file.';

test('a backup of 250 recipes arrives whole, in requests of at most 100, one after another', async () => {
  const server = importServer();
  const { result, notes, pick } = renderImport();
  const backup = backupOf(250);

  await act(() => pick(backup));

  assert.deepEqual(server.requests.map((r) => r.recipes.length), [100, 100, 50]);
  assert.equal(server.mostOpen, 1, 'never two at once');
  assert.equal(new Set(keysOf(server.requests)).size, 3, 'one key per chunk');
  assert.deepEqual([...server.saved].sort(), titlesOf(backup));
  assert.equal(result.current.recipes.length, 250);
  assert.deepEqual(notes, ['Imported 250 recipes']);
  assert.equal(result.current.hook.importing, false);
});

test('1,000 recipes finish although they need more than the 10 imports a minute allowed', async () => {
  const server = importServer();
  const { notes, pick } = renderImport();
  // About 15 KB each: the 1 MiB limit gives chunks of under 100, so more than 10 of them.
  await act(() => pick(backupOf(1000, { notes: 'x'.repeat(15_000) })));

  assert.ok(server.requests.length > 10, `${server.requests.length} requests`);
  assert.deepEqual(server.waits, [60_000], 'waited out Retry-After once');
  assert.equal(server.saved.length, 1000);
  assert.deepEqual(notes, ['Imported 1000 recipes']);
});

test('after a partial failure the same file finishes the import without saving anything twice', async () => {
  let broken = true;
  const server = importServer({
    intercept: ({ number }) => (broken && number === 2 ? json(500, { error: 'Storage is unavailable.' }) : undefined),
  });
  const { result, notes, pick } = renderImport();
  const backup = backupOf(250);

  await act(() => pick(backup));
  assert.equal(server.requests.length, 2, 'stopped at the failure');
  assert.equal(result.current.recipes.length, 100, 'what was saved is shown');
  assert.match(notes[0], /^Imported 100 of 250 recipes\. 150 not imported: Storage is unavailable\. The file still holds the rest/);
  assert.equal(logged.length, 1);

  broken = false;
  await act(() => pick(backup));
  assert.deepEqual(keysOf(server.requests).slice(2, 4), keysOf(server.requests).slice(0, 2), 'the same keys again');
  assert.deepEqual([...server.saved].sort(), titlesOf(backup), 'each recipe saved once');
  assert.equal(result.current.recipes.length, 250, 'and listed once');
  assert.equal(notes[1], 'Imported 250 recipes');
});

test('an import saved although its answer was lost is not saved again by a second try', async () => {
  let losing = true;
  const server = importServer({
    intercept: ({ save }) => {
      if (!losing) return undefined;
      save();
      throw new TypeError('connection lost');
    },
  });
  const { result, notes, pick } = renderImport();
  await act(() => pick(backupOf(2)));
  assert.match(notes[0], /^Imported 0 of 2 recipes\. 2 not confirmed as imported/);

  losing = false;
  await act(() => pick(backupOf(2)));
  assert.equal(new Set(keysOf(server.requests)).size, 1);
  assert.equal(server.saved.length, 2);
  assert.equal(result.current.recipes.length, 2);
});

test('once a file is in, importing it again is a new import; so it is after delete-all', async () => {
  let failing = false;
  const server = importServer({ intercept: () => (failing ? json(500, { error: 'No.' }) : undefined) });
  const { result, pick } = renderImport();
  await act(() => pick(backupOf(2)));
  await act(() => pick(backupOf(2)));
  assert.notEqual(server.requests[0].key, server.requests[1].key);
  assert.equal(server.saved.length, 4);

  failing = true;
  await act(() => pick(backupOf(2)));
  act(() => result.current.hook.forgetSubmissions());
  await act(() => pick(backupOf(2)));
  assert.notEqual(server.requests[2].key, server.requests[3].key);
});

test('two chunks with the same content are both saved', async () => {
  const server = importServer();
  const { pick } = renderImport();
  await act(() => pick(Array.from({ length: 200 }, () => ({ title: 'Same' }))));
  assert.equal(new Set(keysOf(server.requests)).size, 2);
  assert.equal(server.saved.length, 200);
});

test('a recipe too big for any request is named, and the others are imported', async () => {
  const server = importServer();
  const { notes, pick } = renderImport();
  await act(() => pick([{ title: 'A' }, { title: 'Huge', notes: 'x'.repeat(1024 * 1024) }, { title: 'B' }]));
  assert.deepEqual(server.saved, ['A', 'B']);
  assert.deepEqual(notes, [`Imported 2 of 3 recipes. 1 not imported. Too large to import: "Huge". ${ONLY_TOO_LARGE_HINT}`]);
});

test('after a refused entry (400) the message says which recipes to take out, and that makes no duplicates', async () => {
  const server = importServer({
    intercept: ({ recipes }) => {
      const bad = recipes.findIndex((r) => r.title === 'Bad');
      return bad < 0 ? undefined : json(400, { error: `Recipe ${bad + 1}: Title is not allowed.` });
    },
  });
  const { notes, pick } = renderImport();
  const backup = backupOf(250).map((r, i) => (i === 204 ? { title: 'Bad' } : r));

  await act(() => pick(backup));
  assert.equal(server.saved.length, 200);
  assert.doesNotMatch(notes[0], /nothing is added twice/);
  assert.equal(
    notes[0],
    'Imported 200 of 250 recipes. 50 not imported: Recipe 205: Title is not allowed. Before you import a corrected file, ' +
      'take out the recipes already imported, or they are added again: all those before Recipe 201.'
  );

  // Doing what it says: Recipe 201 and later, corrected.
  const corrected = backup.slice(200).map((r) => (r.title === 'Bad' ? { title: 'Good' } : r));
  await act(() => pick(corrected));
  assert.equal(server.saved.length, 250);
  assert.equal(new Set(server.saved).size, 250, 'each recipe saved once');
  assert.equal(notes[1], 'Imported 50 recipes');
});

test('the place to take recipes out up to is right after a chunk was halved', async () => {
  // Too large to store together; the first half fits, and the second holds an entry refused.
  const server = importServer({
    intercept: ({ recipes }) => {
      if (recipes.length > 2) return json(413, { error: 'Split it.' });
      return recipes.some((r) => r.title === 'R3') ? json(400, { error: 'Recipe 2: No.' }) : undefined;
    },
  });
  const { notes, pick } = renderImport();
  await act(() => pick(backupOf(4)));
  assert.deepEqual(server.saved, ['R0', 'R1']);
  assert.match(notes[0], /2 not imported: Recipe 4: No\. .*: all those before Recipe 3\.$/);
});

test('an import answered with success but no readable body is "not confirmed", and trying again saves it once', async () => {
  let garbled = true;
  const server = importServer({
    intercept: ({ save }) => {
      if (!garbled) return undefined;
      save();
      return new Response('<html>', { status: 201 });
    },
  });
  const { notes, pick } = renderImport();
  await act(() => pick(backupOf(2)));
  assert.match(notes[0], /^Imported 0 of 2 recipes\. 2 not confirmed as imported: The service's answer could not be read\./);
  garbled = false;
  await act(() => pick(backupOf(2)));
  assert.equal(server.saved.length, 2);
});

test('an import whose earlier attempt got no answer is "not confirmed", whatever the last answer was', async () => {
  importServer({
    intercept: ({ number, save }) => {
      if (number > 1) return json(500, { error: 'Down.' });
      save();
      throw new TypeError('connection lost');
    },
  });
  const { notes, pick } = renderImport();
  await act(() => pick(backupOf(2)));
  assert.match(notes[0], /^Imported 0 of 2 recipes\. 2 not confirmed as imported: Down\./);
});

test('a chunk the server finds too large to store is sent in halves; a recipe refused alone is named', async () => {
  // The server measures what it stores, which can be over its limit although the body is not.
  const server = importServer({
    intercept: ({ recipes }) =>
      recipes.length > 2 || recipes.some((r) => r.title === 'R3') ? json(413, { error: 'Split it.' }) : undefined,
  });
  const { notes, pick } = renderImport();
  await act(() => pick(backupOf(5)));
  assert.deepEqual([...server.saved].sort(), ['R0', 'R1', 'R2', 'R4']);
  assert.deepEqual(notes, [`Imported 4 of 5 recipes. 1 not imported. Too large to import: "R3". ${ONLY_TOO_LARGE_HINT}`]);
});

/** A wait that ends only when it is aborted, and whether it was. */
function endlessWait() {
  const wait = { started: false, aborted: false };
  const sleep = (_ms, signal) =>
    new Promise((_resolve, reject) => {
      wait.started = true;
      signal.addEventListener('abort', () => {
        wait.aborted = true;
        reject(signal.reason);
      });
    });
  return { wait, sleep };
}

for (const how of ['changeSession', 'unmount']) {
  test(`${how} during a rate-limit wait stops the import: nothing more is sent or said`, async () => {
    const { wait, sleep } = endlessWait();
    const server = importServer({ importsPerMinute: 1, sleep });
    const view = renderImport();
    let done;
    act(() => {
      done = view.pick(backupOf(250));
    });
    await waitFor(() => assert.equal(wait.started, true));

    // Its own act: the render, and the effect that stops the import, happen when act returns.
    act(() => void view[how]());
    assert.equal(wait.aborted, true);
    await act(() => done);
    assert.equal(server.requests.length, 1);
    assert.deepEqual(view.notes, []);
    assert.deepEqual(logged, [], 'stopping is not an error');
  });
}

test('a chunk answered after the session changed is dropped, and no further chunk is sent', async () => {
  let answer;
  const server = importServer({ intercept: ({ save }) => new Promise((resolve) => (answer = () => resolve(save()))) });
  const view = renderImport();
  let done;
  act(() => {
    done = view.pick(backupOf(250));
  });
  await waitFor(() => assert.ok(answer));
  await act(async () => {
    view.changeSession();
    answer();
    await done;
  });
  assert.equal(server.requests.length, 1);
  assert.equal(view.result.current.recipes.length, 0);
  assert.deepEqual(view.notes, []);
});

for (const late of ['a token', 'an error']) {
  test(`sign-out while an import waits for a token frees the next session, which ${late} arriving later cannot touch`, async () => {
    const waiting = [];
    const sent = [];
    restoreApi = replaceApiDependenciesForTests({
      // As the renewal pop-up: it settles when the user acts, and no abort reaches it.
      getToken: () => new Promise((resolve, reject) => waiting.push({ resolve, reject })),
      retry: {
        fetch: (_url, init) => new Promise((resolve) => sent.push({ titles: JSON.parse(init.body).recipes.map((r) => r.title), resolve })),
        sleep: async () => undefined,
        random: () => 0,
      },
    });
    const view = renderImport();
    let first;
    act(() => void (first = view.pick([{ title: 'Old' }])));
    await waitFor(() => assert.equal(waiting.length, 1));
    assert.equal(view.result.current.hook.importing, true);

    act(() => void view.changeSession());
    assert.equal(view.result.current.hook.importing, false, 'the next session is not held back');

    let second;
    act(() => void (second = view.pick([{ title: 'New' }])));
    await waitFor(() => assert.equal(waiting.length, 2));

    // The old import ends while the new one runs.
    await act(async () => {
      if (late === 'a token') waiting[0].resolve('old token');
      else waiting[0].reject(new Error('You signed out.'));
      await first;
    });
    assert.equal(view.result.current.hook.importing, true, 'the new import still counts as running');
    assert.deepEqual(sent, [], 'the old import sent nothing');
    assert.deepEqual(view.notes, []);
    // A second import is still refused while the new one runs.
    await act(() => view.pick([{ title: 'Third' }]));
    assert.equal(waiting.length, 2);

    waiting[1].resolve('new token');
    await waitFor(() => assert.equal(sent.length, 1));
    assert.deepEqual(sent[0].titles, ['New']);
    await act(async () => {
      sent[0].resolve(json(201, { importedCount: 1, recipes: [{ id: 'n', title: 'New' }], etags: {} }));
      await second;
    });
    assert.deepEqual(view.notes, ['Imported 1 recipe']);
    assert.deepEqual(view.result.current.recipes.map((r) => r.id), ['n']);
    assert.equal(view.result.current.hook.importing, false);
  });
}

test('a file that turns out unreadable after the session changed says nothing to the next session', async () => {
  const view = renderImport();
  let finishReading;
  let done;
  act(() => {
    const text = () => new Promise((resolve) => (finishReading = resolve));
    done = view.result.current.hook.handleImportFile({ target: { value: 'x', files: [{ text }] } });
  });
  act(() => void view.changeSession());
  await act(async () => {
    finishReading('not json');
    await done;
  });
  assert.deepEqual(view.notes, []);
  assert.equal(logged.length, 1);
});

test('browser-preview mode has no request limits: everything is imported in one step', async () => {
  const { result, notes, pick } = renderImport({ storageMode: 'browser-local' });
  await act(() => pick(backupOf(250)));
  assert.equal(result.current.recipes.length, 250);
  assert.deepEqual(notes, ['Imported 250 recipes']);
});

test("a file that the browser cannot open is told in plain words, not in the browser's", async () => {
  const { result, notes } = renderImport();
  for (const name of ['NotReadableError', 'NotFoundError', 'SecurityError']) {
    const text = async () => {
      throw new DOMException('The requested file could not be read, typically due to permission problems.', name);
    };
    await act(() => result.current.hook.handleImportFile({ target: { value: 'x', files: [{ text }] } }));
    assert.equal(notes.pop(), 'Nothing was imported: that file could not be read. Try choosing it again.');
  }
});

test('a file that is not JSON, or not a backup, says so', async () => {
  const { result, notes, pick } = renderImport();
  await act(() =>
    result.current.hook.handleImportFile({ target: { value: 'x', files: [{ text: async () => 'not json' }] } })
  );
  await act(() => pick({ other: 1 }));
  const NOT_A_BACKUP =
    "Nothing was imported: that file isn't a RecipeVault backup, or it is damaged. Choose a file you saved with “Export recipes”.";
  assert.deepEqual(notes, [NOT_A_BACKUP, NOT_A_BACKUP]);
});
