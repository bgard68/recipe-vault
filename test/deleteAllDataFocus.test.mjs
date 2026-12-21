// Focus around "Delete all my recipes", wired as App.tsx wires it: the header's Account button
// opens the Security dialog, whose "Delete All My Recipes…" button closes it and opens the
// delete-all dialog in the same update. The confirmation box takes focus on open, and on close
// focus goes back to the Account button, not to <body> (the button that opened the dialog is
// gone by then, removed with the Security dialog).
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { DeleteAllDataDialog } from '../src/components/DeleteAllDataDialog.tsx';
import { SecurityModal } from '../src/components/SecurityModal.tsx';
import { useDeleteAllData } from '../src/hooks/useDeleteAllData.ts';

afterEach(() => cleanup());

// Elements are compared by a short description: a failed assert.equal on two DOM nodes makes
// node:assert inspect the whole happy-dom object graph, which runs for minutes.
const describe = (el) => (el ? `${el.tagName.toLowerCase()} "${el.textContent || el.getAttribute('name') || ''}"` : 'none');
const focused = () => describe(document.activeElement);

const SESSION = {
  userId: 'user-1',
  displayName: 'Test User',
  email: 'test@example.test',
  provider: 'local-preview',
  storage: 'browser-local',
  tokenExpiresAt: null,
};

function AppLike() {
  const [showSecurity, setShowSecurity] = useState(false);
  const [versions] = useState(() => new RecipeVersions());
  const deleteAll = useDeleteAllData({
    storageMode: 'browser-local',
    captureSession: () => () => true,
    notify: () => undefined,
    setRecipes: () => undefined,
    setSelectedRecipe: () => undefined,
    versions,
    reloadRecipes: () => undefined,
  });
  return h(
    'div',
    null,
    h('button', { type: 'button', onClick: () => setShowSecurity(true) }, 'Account'),
    showSecurity &&
      h(SecurityModal, {
        session: SESSION,
        onClose: () => setShowSecurity(false),
        onRefreshToken: async () => null,
        onSessionUpdated: () => undefined,
        onSignOut: () => undefined,
        onDeleteAllData: () => {
          setShowSecurity(false);
          deleteAll.openDeleteAll();
        },
      }),
    h(DeleteAllDataDialog, { state: deleteAll })
  );
}

function openDeleteAllFromSecurity() {
  render(h(AppLike));
  const account = screen.getByRole('button', { name: 'Account' });
  account.focus();
  fireEvent.click(account);
  const handover = screen.getByRole('button', { name: /Delete All My Recipes…/ });
  handover.focus();
  fireEvent.click(handover);
  return account;
}

test('the delete-all dialog opens with focus in the confirmation box', () => {
  openDeleteAllFromSecurity();
  assert.equal(screen.queryByRole('dialog', { name: /Account & Security/ }), null, 'the Security dialog closed');
  assert.equal(focused(), describe(screen.getByRole('textbox')));
});

test('cancelling the delete-all dialog returns focus to the Account button, not to the page', () => {
  const account = openDeleteAllFromSecurity();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(focused(), describe(account));
});

test('closing with Escape also returns focus to the Account button', () => {
  const account = openDeleteAllFromSecurity();
  fireEvent.keyDown(window, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(focused(), describe(account));
});
