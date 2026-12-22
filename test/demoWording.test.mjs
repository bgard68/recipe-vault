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
    'Every demo recipe in this browser will be deleted permanently, including the samples. ' +
      'This cannot be undone. Export a backup first if you may want them back.'
  );
  assert.doesNotMatch(screen.getByRole('dialog').textContent, /account/i);
});

test('delete all: the signed-in wording is unchanged', () => {
  render(h(DeleteAllDataDialog, { state: deleteAllState, isDemo: false }));
  assert.equal(
    description(),
    'Every recipe in your account will be deleted permanently, including the samples. ' +
      'This cannot be undone. Export a backup first if you may want them back.'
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

test('restore samples: the signed-in wording is unchanged', () => {
  render(h(RestoreSamplesDialog, { restore: restoreState, isDemo: false }));
  assert.equal(
    description(),
    'Bring back the sample recipes every new account starts with. Recipes you created yourself are never changed.'
  );
});
