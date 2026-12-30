// One Escape, one dialog: with any dialog open over any other, only the one opened last reacts, by
// its own rule, and the one below keeps what it shows (a share link is shown only once).
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, Fragment } from 'react';
import { flushSync } from 'react-dom';

// Components import their own stylesheet, which Node cannot load.
registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context),
});
const { setCurrentSession } = await import('../src/api/authSessionStore.ts');
const { DeleteAllDataModal } = await import('../src/components/DeleteAllDataDialog.tsx');
const { DemoAccountDialog } = await import('../src/components/DemoAccountDialog.tsx');
const { DialogFrame } = await import('../src/components/DialogFrame.tsx');
const { ImportRepeatsDialog } = await import('../src/components/ImportRepeatsDialog.tsx');
const { PhotoTransferModal } = await import('../src/components/PhotoTransferModal.tsx');
const { RecipeDetailModal } = await import('../src/components/RecipeDetailModal.tsx');
const { RecipeFormModal } = await import('../src/components/RecipeFormModal.tsx');
const { RestoreSamplesModal } = await import('../src/components/RestoreSamplesModal.tsx');
const { SaveConflictDialog } = await import('../src/components/SaveConflictDialog.tsx');
const { SecurityModal } = await import('../src/components/SecurityModal.tsx');
const { ShareRecipeDialog } = await import('../src/components/ShareRecipeDialog.tsx');
const { ShoppingListClearDialog } = await import('../src/components/ShoppingListClearDialog.tsx');
const { INITIAL_RECIPES } = await import('../src/data/seedRecipes.ts');

const RECIPE = INITIAL_RECIPES[0];
const SESSION = { isAuthenticated: true, userId: 'one', email: 'cook@example.com', provider: 'entra-external-id' };
const nothing = () => undefined;
const FOUND = { total: 2, repeated: [RECIPE] };

/** Every dialog that closes on Escape with the shared hook, given what to call when it closes. */
const DIALOGS = {
  DeleteAllDataModal: (onClose, busy = false) => h(DeleteAllDataModal, { busy, errorMessage: null, onConfirm: nothing, onClose }),
  DemoAccountDialog: (onClose) => h(DemoAccountDialog, { onClose, onSignIn: nothing, onDeleteAllData: nothing }),
  DialogFrame: (onClose) => h(DialogFrame, { title: 'Frame', onClose }, 'text'),
  ImportRepeatsDialog: (onClose) => h(ImportRepeatsDialog, { repeats: { question: { ...FOUND, answer: onClose } } }),
  PhotoTransferModal: (onClose) => h(PhotoTransferModal, { icon: 'i', title: 'Pictures', text: 'text', onLeave: onClose }, null),
  RecipeDetailModal: (onClose) =>
    h(RecipeDetailModal, {
      recipe: RECIPE,
      onClose,
      onEdit: nothing,
      onDuplicate: nothing,
      onDelete: async () => undefined,
      onToggleFavorite: nothing,
      onRate: nothing,
    }),
  RecipeFormModal: (onClose, saving = false) =>
    h(RecipeFormModal, { initial: null, saving, onCancel: onClose, onSubmit: async () => undefined }),
  RestoreSamplesModal: (onClose, busy = false) =>
    h(RestoreSamplesModal, { busy, errorMessage: null, onRestore: nothing, onClose }),
  SaveConflictDialog: (onClose, busy = false) =>
    h(SaveConflictDialog, { recipeTitle: 'Soup', busy, onLoadTheirs: nothing, onKeepMine: nothing, onDismiss: onClose }),
  SecurityModal: (onClose) =>
    h(SecurityModal, {
      session: SESSION,
      onClose,
      onRefreshToken: async () => null,
      onSessionUpdated: nothing,
      onSignOut: nothing,
      onDeleteAllData: nothing,
    }),
  ShareRecipeDialog: (onClose) => h(ShareRecipeDialog, { recipe: RECIPE, onClose }),
  ShoppingListClearDialog: (onClose) => h(ShoppingListClearDialog, { count: 2, onConfirm: nothing, onClose }),
};
const NAMES = Object.keys(DIALOGS);

const realFetch = globalThis.fetch;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  globalThis.fetch = async (_url, init) =>
    init.method === 'POST' ? json(200, { token: 'A'.repeat(42) + '_' }) : json(200, { shared: false });
  setCurrentSession({ userId: 'one' });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const escape = (target = document.activeElement) => act(async () => void fireEvent.keyDown(target, { key: 'Escape' }));

/** The first dialog, then the second opened over it. Each stays until the test takes it away. */
async function openOver(lower, upper) {
  const view = render(h(Fragment, null, h(Fragment, { key: 'lower' }, lower)));
  const show = (...dialogs) =>
    act(async () => view.rerender(h(Fragment, null, dialogs.map((d, i) => h(Fragment, { key: ['lower', 'upper'][i] }, d)))));
  await show(lower);
  await show(lower, upper);
  return show;
}

for (const upper of NAMES) {
  test(`Escape with ${upper} on top closes it alone, whatever is below, and then the one below`, async () => {
    for (const lower of NAMES) {
      const closed = [];
      const below = DIALOGS[lower](() => void closed.push('lower'));
      const show = await openOver(below, DIALOGS[upper](() => void closed.push('upper')));
      await escape();
      assert.deepEqual(closed, ['upper'], `over ${lower}`);
      await show(below);
      await escape();
      assert.deepEqual(closed, ['upper', 'lower'], `${lower}, once it is alone`);
      cleanup();
    }
  });
}

test('a question about an import does not take a new share link with it', async () => {
  let shareClosed = 0;
  let answer = null;
  const share = DIALOGS.ShareRecipeDialog(() => (shareClosed += 1));
  const view = render(h(Fragment, null, share));
  fireEvent.click(await screen.findByRole('button', { name: 'Create a link' }));
  const link = (await screen.findByLabelText('Link to this recipe')).value;
  const question = DIALOGS.ImportRepeatsDialog((choice) => (answer = choice));
  await act(async () => view.rerender(h(Fragment, null, share, question)));

  await escape();
  assert.deepEqual([answer, shareClosed], ['cancel', 0]);
  assert.equal(screen.getByLabelText('Link to this recipe').value, link);
});

for (const name of ['DeleteAllDataModal', 'RecipeFormModal', 'RestoreSamplesModal', 'SaveConflictDialog']) {
  test(`${name} while it is busy: Escape closes neither it nor the dialog below`, async () => {
    for (const lower of NAMES) {
      const closed = [];
      await openOver(DIALOGS[lower](() => void closed.push('lower')), DIALOGS[name](() => void closed.push('upper'), true));
      await escape();
      assert.deepEqual(closed, [], `over ${lower}`);
      cleanup();
    }
  });
}

test('a dialog that goes away at once does not hand the same Escape to the one below', async () => {
  // In a browser React may take the top dialog off the page between two listeners of one event.
  const closed = [];
  let view = null;
  const lower = () => DIALOGS.DialogFrame(() => void closed.push('lower'));
  const closeUpper = () => {
    closed.push('upper');
    flushSync(() => view.rerender(h(Fragment, null, lower())));
  };
  view = render(h(Fragment, null, lower()));
  view.rerender(h(Fragment, null, lower(), DIALOGS.SaveConflictDialog(closeUpper)));
  // Rendered anew with other handlers, as App does all the time: the lower one must not end up last in line.
  view.rerender(h(Fragment, null, lower(), DIALOGS.SaveConflictDialog(closeUpper)));
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
  document.activeElement.dispatchEvent(event);
  assert.deepEqual(closed, ['upper']);
});

test('an Escape sent to the document or the window itself closes the top dialog, once', async () => {
  for (const target of [document, window]) {
    const closed = [];
    await openOver(
      DIALOGS.RecipeDetailModal(() => void closed.push('lower')),
      DIALOGS.ShareRecipeDialog(() => void closed.push('upper'))
    );
    await escape(target);
    assert.deepEqual(closed, ['upper']);
    cleanup();
  }
});

test('in the recipe window, the first Escape is the open More menu’s and the next one the window’s', async () => {
  let closed = 0;
  render(DIALOGS.RecipeDetailModal(() => (closed += 1)));
  fireEvent.click(screen.getByRole('button', { name: /^More/ }));
  assert.ok(screen.getByRole('menu'));
  await escape();
  assert.deepEqual([closed, screen.queryByRole('menu')], [0, null]);
  await escape();
  assert.equal(closed, 1);
});

test('other keys close nothing', async () => {
  let closed = 0;
  render(DIALOGS.DialogFrame(() => (closed += 1)));
  for (const key of ['Enter', 'a', 'Esc ape']) fireEvent.keyDown(document.activeElement, { key });
  assert.equal(closed, 0);
});
