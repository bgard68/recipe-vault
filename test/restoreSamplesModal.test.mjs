// RestoreSamplesModal in a DOM: each restore mode sends its own mode, a double click on a
// restore button sends one request, not two, and a failure is shown in the open dialog.
//
// The end-to-end tests render RestoreSamplesDialog, the same component App.tsx renders to wire the
// modal to the real useRestoreSamples hook, with the real restoreSampleRecipes API call; only the
// token source and fetch underneath are replaced, through the recipesApi test seam. Rendering App
// itself would pull in MSAL sign-in, which is not what these tests are about.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { RestoreSamplesDialog, RestoreSamplesModal } from '../src/components/RestoreSamplesModal.tsx';
import { useRestoreSamples } from '../src/hooks/useRestoreSamples.ts';

let restoreApi = () => undefined;

afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
});

const SAMPLE = {
  id: 'seed-soup',
  userId: 'u1',
  title: 'Sample soup',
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
};

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/**
 * Routes the API's fetch to `respond`, recording each request. `respond` returns the Response, or
 * a promise of one the test settles itself.
 */
function fakeServer(respond) {
  const requests = [];
  const fetch = (url, init) => {
    requests.push({ url, init });
    return respond(url, init);
  };
  restoreApi = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch, sleep: async () => undefined, random: () => 0 },
  });
  return requests;
}

/**
 * The modal wired to useRestoreSamples by RestoreSamplesDialog, the component App.tsx renders,
 * with a toast for the outcome.
 */
function Harness() {
  const [recipes, setRecipes] = useState([]);
  const [, setSelectedRecipe] = useState(null);
  const [toast, setToast] = useState(null);
  const [versions] = useState(() => new RecipeVersions());
  const restore = useRestoreSamples({
    storageMode: 'cosmos',
    captureSession: () => () => true,
    notify: setToast,
    setRecipes,
    setSelectedRecipe,
    versions,
  });
  return h(
    'div',
    null,
    h('button', { type: 'button', onClick: () => restore.setShowRestoreSamples(true) }, 'Open restore'),
    h('p', { 'data-testid': 'recipe-count' }, String(recipes.length)),
    h(RestoreSamplesDialog, { restore }),
    toast && h('div', { role: 'status' }, toast)
  );
}

function renderModal(overrides = {}) {
  const calls = [];
  render(
    h(RestoreSamplesModal, {
      busy: false,
      errorMessage: null,
      onRestore: (mode) => calls.push(mode),
      onClose: () => calls.push('close'),
      ...overrides,
    })
  );
  return calls;
}

const sentMode = (request) => JSON.parse(request.init.body).mode;

// A boolean, not the element: a failing assert.equal on a happy-dom element makes Node inspect
// its whole object graph, which on every waitFor retry ran the test process out of memory.
const dialogIsOpen = () => screen.queryByRole('dialog') !== null;

test('"Add back missing samples" asks for the missing mode', () => {
  const calls = renderModal();
  fireEvent.click(screen.getByRole('button', { name: 'Add back missing samples' }));
  assert.deepEqual(calls, ['missing']);
});

test('"Reset samples to original" asks for the reset mode', () => {
  const calls = renderModal();
  fireEvent.click(screen.getByRole('button', { name: 'Reset samples to original' }));
  assert.deepEqual(calls, ['reset']);
});

for (const [buttonName, mode] of [
  ['Add back missing samples', 'missing'],
  ['Reset samples to original', 'reset'],
]) {
  test(`wired as in App, "${buttonName}" POSTs mode "${mode}" to the restore endpoint`, async () => {
    const requests = fakeServer(() => jsonResponse({ restoredCount: 0, recipes: [], etags: {} }));
    render(h(Harness));
    fireEvent.click(screen.getByRole('button', { name: 'Open restore' }));
    fireEvent.click(screen.getByRole('button', { name: buttonName }));

    await waitFor(() => assert.equal(dialogIsOpen(), false));
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/api\/recipes\/samples\/restore$/);
    assert.equal(requests[0].init.method, 'POST');
    assert.equal(sentMode(requests[0]), mode);
    assert.equal(screen.getByRole('status').textContent, 'All sample recipes are already there');
  });
}

for (const buttonName of ['Add back missing samples', 'Reset samples to original']) {
  test(`a double click on "${buttonName}" sends exactly one request`, async () => {
    let answer;
    const pending = new Promise((resolve) => {
      answer = resolve;
    });
    const requests = fakeServer(() => pending);
    render(h(Harness));
    fireEvent.click(screen.getByRole('button', { name: 'Open restore' }));

    const button = screen.getByRole('button', { name: buttonName });
    fireEvent.click(button);
    fireEvent.click(button);

    // The first request is in flight: the dialog shows it is busy and the second click sent nothing.
    await waitFor(() => assert.equal(requests.length, 1));
    assert.equal(button.disabled, true);
    assert.equal(screen.getByRole('button', { name: 'Cancel' }).disabled, true);
    // Let any request the second click might have started reach fetch before counting again.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.equal(requests.length, 1, 'the second click must not send a second request');

    await act(async () => {
      answer(jsonResponse({ restoredCount: 1, recipes: [SAMPLE], etags: { [SAMPLE.id]: '"v1"' } }));
    });

    await waitFor(() => assert.equal(dialogIsOpen(), false));
    assert.equal(screen.getByRole('status').textContent, 'Restored 1 sample recipe');
    assert.equal(screen.getByTestId('recipe-count').textContent, '1');
    assert.equal(requests.length, 1);
  });
}

test('wired as in App, a failed restore shows its error in the dialog, which stays open', async (t) => {
  // useRestoreSamples logs the failure with console.error; keep it out of the test output.
  t.mock.method(console, 'error', () => undefined);
  fakeServer(() => Promise.resolve(new Response(JSON.stringify({ error: 'Bad request' }), { status: 400 })));
  render(h(Harness));
  fireEvent.click(screen.getByRole('button', { name: 'Open restore' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add back missing samples' }));

  await waitFor(() => assert.equal(screen.queryByRole('alert') !== null, true));
  assert.equal(dialogIsOpen(), true);
  assert.equal(screen.getByRole('button', { name: 'Add back missing samples' }).disabled, false);

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.equal(dialogIsOpen(), false);
});
