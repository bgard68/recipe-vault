// "Delete all my recipes" in a DOM: the request carries the confirmation header, the button
// stays disabled until DELETE is typed, success empties the list and its versions and says how
// many were deleted, a failure is shown in the open dialog, and browser-preview mode empties the
// preview user's local list.
//
// The end-to-end tests render DeleteAllDataDialog, the same component App.tsx renders, wired to
// the real useDeleteAllData hook and the real deleteAllMyData API call; only the token source and
// fetch underneath are replaced, through the recipesApi test seam.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { CONFIRM_DELETE_ALL_HEADER, CONFIRM_DELETE_ALL_VALUE, deleteAllMyDataRequest } from '../src/api/recipeRequests.ts';
import { deleteAllMyData, loadRecipes, replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { DeleteAllDataDialog, WAITING_FOR_WRITES_MESSAGE } from '../src/components/DeleteAllDataDialog.tsx';
import { deletedMessage, useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';
import { API_WAKE_BUDGET_MS } from '../src/api/apiWakeup.ts';

let restoreApi = () => undefined;

afterEach(() => {
  cleanup();
  restoreApi();
  restoreApi = () => undefined;
  localStorage.clear();
});

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fakeServer(respond) {
  const requests = [];
  const fetch = async (url, init) => {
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
 * The dialog wired to useDeleteAllData, as App.tsx wires it, over a list of two recipes.
 * serverRecipes is what a reload of the list finds (by default, nothing changed); sessionCurrent
 * says whether the session is still the one the delete started in.
 */
function Harness({ storageMode = 'cosmos', serverRecipes = null, sessionCurrent = () => true }) {
  const [recipes, setRecipes] = useState([{ id: 'a' }, { id: 'b' }]);
  const [selected, setSelectedRecipe] = useState({ id: 'a' });
  const [toast, setToast] = useState(null);
  const [reloads, setReloads] = useState(0);
  const [versions] = useState(() => {
    const v = new RecipeVersions();
    v.set('a', '"1"');
    v.set('b', '"2"');
    return v;
  });
  const deleteAll = useDeleteAllData({
    storageMode,
    captureSession: () => sessionCurrent,
    notify: setToast,
    setRecipes,
    setSelectedRecipe,
    versions,
    reloadRecipes: () => {
      setReloads((n) => n + 1);
      if (serverRecipes) setRecipes(serverRecipes);
    },
  });
  return h(
    'div',
    null,
    h('button', { type: 'button', onClick: deleteAll.openDeleteAll }, 'Open delete all'),
    h('p', { 'data-testid': 'reloads' }, String(reloads)),
    h('p', { 'data-testid': 'recipe-count' }, String(recipes.length)),
    h('p', { 'data-testid': 'version-count' }, String(versions.size)),
    h('p', { 'data-testid': 'selected' }, selected ? selected.id : 'none'),
    h(DeleteAllDataDialog, { state: deleteAll }),
    toast && h('div', { role: 'status' }, toast)
  );
}

const confirmButton = () => screen.getByRole('button', { name: 'Delete recipes' });
const tickRecipes = () => fireEvent.click(screen.getByRole('checkbox', { name: /^Recipes/ }));
const typeConfirmation = (text) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });

test('the request is DELETE /api/me/data with the confirmation header', () => {
  const { url, init } = deleteAllMyDataRequest('https://api', ['recipes']);
  assert.equal(url, 'https://api/api/me/data?parts=recipes');
  assert.equal(init.method, 'DELETE');
  assert.equal(new Headers(init.headers).get(CONFIRM_DELETE_ALL_HEADER), CONFIRM_DELETE_ALL_VALUE);
  assert.equal(CONFIRM_DELETE_ALL_HEADER, 'X-Confirm-Delete-All');
  assert.equal(CONFIRM_DELETE_ALL_VALUE, 'delete-chosen-data');
});

test('the dialog is an accessible modal, and the delete button waits for DELETE typed exactly', () => {
  render(h(Harness));
  fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
  tickRecipes();
  const dialog = screen.getByRole('dialog', { name: 'Delete my data' });
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.match(dialog.getAttribute('aria-describedby') ?? '', /delete-all-description/);

  assert.equal(confirmButton().disabled, true);
  for (const nearly of ['delete', 'DELETE ', 'DELET']) {
    typeConfirmation(nearly);
    assert.equal(confirmButton().disabled, true, `enabled by ${JSON.stringify(nearly)}`);
  }
  typeConfirmation('DELETE');
  assert.equal(confirmButton().disabled, false);
});

test('confirming deletes everything: list, versions and open recipe cleared, and the count announced', async () => {
  const requests = fakeServer(() => jsonResponse(200, { deletedCount: 2, deletedParts: ['recipes'] }));
  render(h(Harness));
  fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
  tickRecipes();
  typeConfirmation('DELETE');
  fireEvent.click(confirmButton());

  await waitFor(() => assert.equal(screen.getByRole('status').textContent, 'Deleted 2 recipes'));
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/me\/data\?parts=recipes$/);
  assert.equal(requests[0].init.method, 'DELETE');
  assert.equal(new Headers(requests[0].init.headers).get('X-Confirm-Delete-All'), 'delete-chosen-data');
  assert.equal(screen.getByTestId('recipe-count').textContent, '0');
  assert.equal(screen.getByTestId('version-count').textContent, '0');
  assert.equal(screen.getByTestId('selected').textContent, 'none');
  assert.equal(screen.queryByRole('dialog'), null, 'the dialog closes');
});

test('a failure is shown in the dialog, which stays open, and nothing is cleared', async () => {
  fakeServer(() => jsonResponse(500, { error: 'Storage is unavailable.' }));
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    render(h(Harness));
    fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
    tickRecipes();
    typeConfirmation('DELETE');
    fireEvent.click(confirmButton());
    await waitFor(() => assert.equal(screen.getByRole('alert').textContent, 'Storage is unavailable.'));
  } finally {
    console.error = originalError;
  }
  assert.ok(screen.getByRole('dialog'));
  assert.equal(screen.getByTestId('recipe-count').textContent, '2');
  assert.equal(screen.getByTestId('version-count').textContent, '2');
  assert.equal(errors.length, 1, 'the failure is logged once');
});

test('a malformed deletedCount is not shown as a number', async () => {
  fakeServer(() => jsonResponse(200, { deletedCount: '<b>9</b>', deletedParts: ['recipes'] }));
  render(h(Harness));
  fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
  tickRecipes();
  typeConfirmation('DELETE');
  fireEvent.click(confirmButton());
  await waitFor(() => assert.equal(screen.getByRole('status').textContent, 'Deleted all your recipes'));
});

test('each delete-all attempt may take the whole wake-up budget, not the usual 30 s', () => {
  const { options } = deleteAllMyDataRequest('https://api', ['recipes']);
  assert.equal(options.attemptTimeoutMs, API_WAKE_BUDGET_MS);
});

/** Opens the dialog, types DELETE and confirms; console.error is captured, not printed. */
async function confirmAndCapture(expectAlert) {
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
    tickRecipes();
    typeConfirmation('DELETE');
    fireEvent.click(confirmButton());
    await waitFor(() => assert.equal(screen.getByRole('alert').textContent, expectAlert));
  } finally {
    console.error = originalError;
  }
  return errors;
}

test('a delete that failed part-way reloads the list, so it shows only what is left', async () => {
  fakeServer(() => jsonResponse(500, { error: 'Stopped part-way.' }));
  render(h(Harness, { serverRecipes: [{ id: 'b' }] }));
  await confirmAndCapture('Stopped part-way.');
  assert.equal(screen.getByTestId('reloads').textContent, '1');
  assert.equal(screen.getByTestId('recipe-count').textContent, '1', 'the list matches the server');
  assert.ok(screen.getByRole('dialog'), 'the dialog stays open for a retry');
});

test('a failed delete does not reload the list once the session has changed', async () => {
  let current = true;
  render(h(Harness, { serverRecipes: [{ id: 'b' }], sessionCurrent: () => current }));
  // The session changes (sign-out, or another sign-in) while the request is in flight.
  fakeServer(async () => {
    current = false;
    return jsonResponse(500, { error: 'Stopped part-way.' });
  });
  await confirmAndCapture('Stopped part-way.');
  assert.equal(screen.getByTestId('reloads').textContent, '0');
  assert.equal(screen.getByTestId('recipe-count').textContent, '2');
});

test('a retry that finishes a failed run does not claim its count is the total', async () => {
  let calls = 0;
  fakeServer(() => (++calls === 1 ? jsonResponse(500, { error: 'Stopped part-way.' }) : jsonResponse(200, { deletedCount: 3, deletedParts: ['recipes'] })));
  render(h(Harness));
  await confirmAndCapture('Stopped part-way.');
  fireEvent.click(confirmButton());
  await waitFor(() => assert.equal(screen.getByRole('status').textContent, 'Deleted all your recipes'));
  assert.equal(calls, 2);
});

test('a delete resent by the retry policy does not claim the last attempt\'s count is the total', async () => {
  let calls = 0;
  const requests = fakeServer(() =>
    ++calls === 1 ? jsonResponse(503, { error: 'Busy.' }) : jsonResponse(200, { deletedCount: 1, deletedParts: ['recipes'] })
  );
  render(h(Harness));
  fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
  tickRecipes();
  typeConfirmation('DELETE');
  fireEvent.click(confirmButton());
  await waitFor(() => assert.equal(screen.getByRole('status').textContent, 'Deleted all your recipes'));
  assert.equal(requests.length, 2, 'the 503 was resent');
});

test('the toast shows the count only for a whole run', () => {
  assert.equal(deletedMessage(1, true), 'Deleted 1 recipe');
  assert.equal(deletedMessage(4, true), 'Deleted 4 recipes');
  assert.equal(deletedMessage(4, false), 'Deleted all your recipes');
  assert.equal(deletedMessage(null, true), 'Deleted all your recipes');
});

test('browser-preview mode empties the local list, and the samples do not come back on reload', async () => {
  const before = await loadRecipes('browser-local');
  assert.ok(before.recipes.length > 0, 'the preview starts with the samples');
  const result = await deleteAllMyData('browser-local', ['recipes']);
  assert.equal(result.deletedCount, before.recipes.length);
  assert.deepEqual((await loadRecipes('browser-local')).recipes, []);
});

// Waiting for writes in flight: a create, duplicate, import or restore that lands after the
// delete would bring its recipe back, so the delete is not sent until they settle.

/**
 * The dialog wired to useDeleteAllData, with writesInFlight controlled by the test as App.tsx
 * controls it from the other hooks. "Delete directly" calls the hook's entry point with the
 * typed confirmation, skipping the dialog's disabled button, as any other caller could.
 */
function GatedHarness({ writesInFlight }) {
  const [recipes, setRecipes] = useState([{ id: 'a' }]);
  const [, setSelectedRecipe] = useState(null);
  const [toast, setToast] = useState(null);
  const [versions] = useState(() => new RecipeVersions());
  const deleteAll = useDeleteAllData({
    storageMode: 'cosmos',
    captureSession: () => () => true,
    notify: setToast,
    setRecipes,
    setSelectedRecipe,
    versions,
    reloadRecipes: () => undefined,
    writesInFlight,
  });
  return h(
    'div',
    null,
    h('button', { type: 'button', onClick: deleteAll.openDeleteAll }, 'Open delete all'),
    h('button', { type: 'button', onClick: () => void deleteAll.handleDeleteAll('DELETE', ['recipes']) }, 'Delete directly'),
    h('p', { 'data-testid': 'recipe-count' }, String(recipes.length)),
    h(DeleteAllDataDialog, { state: deleteAll }),
    toast && h('div', { 'data-testid': 'toast' }, toast)
  );
}

test('delete is refused while a write is in flight, even by a caller that skips the dialog', async () => {
  const requests = fakeServer(() => jsonResponse(200, { deletedCount: 1, deletedParts: ['recipes'] }));
  render(h(GatedHarness, { writesInFlight: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete directly' }));
  // Give a sent request every chance to show up before checking that none was sent.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests.length, 0, 'no DELETE was sent');
  assert.equal(screen.getByTestId('recipe-count').textContent, '1');
  assert.equal(screen.queryByTestId('toast'), null);
});

test('delete is sent once the writes in flight have settled', async () => {
  const requests = fakeServer(() => jsonResponse(200, { deletedCount: 1, deletedParts: ['recipes'] }));
  const { rerender } = render(h(GatedHarness, { writesInFlight: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete directly' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests.length, 0);

  rerender(h(GatedHarness, { writesInFlight: false }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete directly' }));
  await waitFor(() => assert.equal(screen.getByTestId('toast').textContent, 'Deleted 1 recipe'));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.method, 'DELETE');
  assert.equal(screen.getByTestId('recipe-count').textContent, '0');
});

test('while a write is in flight the dialog\'s delete button is disabled and says it is waiting', async () => {
  const requests = fakeServer(() => jsonResponse(200, { deletedCount: 1, deletedParts: ['recipes'] }));
  const { rerender } = render(h(GatedHarness, { writesInFlight: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Open delete all' }));
  tickRecipes();
  typeConfirmation('DELETE');
  assert.equal(confirmButton().disabled, true, 'disabled although DELETE is typed');
  assert.equal(screen.getByRole('status').textContent, WAITING_FOR_WRITES_MESSAGE);
  assert.match(WAITING_FOR_WRITES_MESSAGE, /^Waiting for saves to finish/);
  // Submitting the form (Enter in the text box) is refused too.
  fireEvent.submit(screen.getByRole('textbox').closest('form'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests.length, 0);

  rerender(h(GatedHarness, { writesInFlight: false }));
  assert.equal(screen.queryByText(WAITING_FOR_WRITES_MESSAGE), null, 'the note goes once the writes settle');
  assert.equal(confirmButton().disabled, false);
  fireEvent.click(confirmButton());
  await waitFor(() => assert.equal(screen.getByTestId('toast').textContent, 'Deleted 1 recipe'));
  assert.equal(requests.length, 1);
});
