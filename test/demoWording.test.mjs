// The delete-all and restore-samples dialogs in the demo, where there is no account to speak of,
// and signed in, where the wording is pinned as it was.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { DeleteAllDataDialog } from '../src/components/DeleteAllDataDialog.tsx';
import { RestoreSamplesDialog } from '../src/components/RestoreSamplesModal.tsx';

afterEach(cleanup);

const noop = () => undefined;

const deleteAllState = {
  showDeleteAll: true,
  deletingAll: false,
  waitingForWrites: false,
  waitingForLoad: false,
  deleteAllError: null,
  handleDeleteAll: noop,
  closeDeleteAll: noop,
};

const restoreState = {
  showRestoreSamples: true,
  restoringSamples: false,
  restoreError: null,
  handleRestoreSamples: noop,
  closeRestoreSamples: noop,
};

/** The text a screen reader gives as the open dialog's description. */
function description() {
  const id = screen.getByRole('dialog').getAttribute('aria-describedby');
  return document.getElementById(id).textContent;
}

test('delete all: the demo speaks of this browser, not an account', () => {
  render(h(DeleteAllDataDialog, { state: deleteAllState, isDemo: true }));
  assert.equal(
    description(),
    'What you choose is deleted from this browser permanently. This cannot be undone. Export first if you may ' +
      'want your recipes back. The export has your recipes and photos, not the meal plan or shopping list.'
  );
  assert.doesNotMatch(screen.getByRole('dialog').textContent, /account/i);
});

test('delete all: the signed-in wording', () => {
  render(h(DeleteAllDataDialog, { state: deleteAllState, isDemo: false }));
  assert.equal(
    description(),
    'What you choose is deleted permanently. This cannot be undone. Export first if you may want your recipes ' +
      'back. The export has your recipes and photos, not the meal plan or shopping list. Your sign-in account is not deleted.'
  );
});

test('restore samples: the demo speaks of the demo, not an account', () => {
  render(h(RestoreSamplesDialog, { restore: restoreState, isDemo: true }));
  assert.equal(
    description(),
    'Bring back the sample recipes the demo starts with. Recipes you created yourself are never changed.'
  );
  assert.doesNotMatch(screen.getByRole('dialog').textContent, /account/i);
});

test('restore samples: only the reset, and only with an account, warns that shared links stop', () => {
  const warning = /Shared links to any sample recipe will stop working\./;
  const section = (name) => screen.getByRole('heading', { name }).closest('section').textContent;

  render(h(RestoreSamplesDialog, { restore: restoreState, isDemo: false }));
  assert.match(section('Reset samples to original'), warning);
  assert.doesNotMatch(section('Add back missing samples'), /link/i);
  cleanup();

  // Demo recipes cannot be shared, so there is no link to lose.
  render(h(RestoreSamplesDialog, { restore: restoreState, isDemo: true }));
  assert.doesNotMatch(screen.getByRole('dialog').textContent, /link/i);
});

test('restore samples: the signed-in wording is unchanged', () => {
  render(h(RestoreSamplesDialog, { restore: restoreState, isDemo: false }));
  assert.equal(
    description(),
    'Bring back the sample recipes every new account starts with. Recipes you created yourself are never changed.'
  );
});
