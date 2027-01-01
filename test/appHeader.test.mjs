// The app header: every action as a button on a wide screen, and on a phone the less used ones by
// name in the "More" menu. How the menu itself handles keys is in recipeDetailHeader.test.mjs.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, createRef, useState } from 'react';
import { AppFooter } from '../src/components/AppFooter.tsx';
import { AppHeader } from '../src/components/AppHeader.tsx';
import { RestoreSamplesModal } from '../src/components/RestoreSamplesModal.tsx';

const realWidth = window.innerWidth;
afterEach(() => {
  cleanup();
  window.happyDOM.setViewport({ width: realWidth });
});

function headerProps(calls, props) {
  const record = (name) => () => calls.push(name);
  return {
    isDemo: false,
    storageMode: 'cosmos',
    theme: 'light',
    importing: false,
    listLoading: false,
    listFailed: false,
    fileInputRef: createRef(),
    onExport: record('export'),
    onImportFile: record('file'),
    onRestoreSamples: record('restore'),
    onToggleTheme: record('theme'),
    onAccount: record('account'),
    onSignOut: record('leave'),
    onNewRecipe: record('new'),
    view: 'recipes',
    onViewChange: record('view'),
    ...props,
  };
}
function show(props = {}) {
  const calls = [];
  render(h(AppHeader, headerProps(calls, props)));
  const input = document.querySelector('input[name="importFile"]');
  input.click = () => calls.push('choose file');
  return { calls, input };
}
const more = () => screen.getByRole('button', { name: 'More' });
const items = () => screen.getAllByRole('menuitem');
const LABELS = ['Export recipes', 'Import recipes', 'Restore sample recipes', 'Account', 'Sign out'];

test('the menu names every action, and each does what its button does', () => {
  const { calls } = show();
  const buttons = LABELS.map((name) => screen.getByRole('button', { name }));
  buttons.forEach((b) => fireEvent.click(b));
  const byButton = calls.splice(0);
  assert.deepEqual(byButton, ['export', 'choose file', 'restore', 'account', 'leave']);
  LABELS.forEach((name) => {
    fireEvent.click(more());
    fireEvent.click(screen.getByRole('menuitem', { name }));
    assert.ok(document.activeElement === more(), `${name}: focus is back on More`);
  });
  assert.deepEqual(calls, byButton);
});

test('it opens on its first item, and Escape gives focus back', () => {
  show();
  fireEvent.click(more());
  assert.deepEqual(items().map((i) => i.textContent), LABELS);
  assert.equal(document.activeElement.textContent, 'Export recipes');
  fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
  assert.equal(document.activeElement.textContent, 'Import recipes');
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  assert.equal(screen.queryByRole('menu') === null, true);
  assert.ok(document.activeElement === more());
});

test('what waits for the recipes waits in the menu too, and the demo is left, not signed out of', () => {
  show({ listLoading: true, isDemo: true });
  fireEvent.click(more());
  assert.deepEqual(items().map((i) => i.disabled), [true, true, true, false, false]);
  assert.equal(items().at(-1).textContent, 'Leave demo');
  cleanup();
  show({ listFailed: true, importing: true });
  fireEvent.click(more());
  assert.deepEqual(items().map((i) => i.disabled), [true, true, false, false, false]);
});

test('up to 720 px the More menu shows, wider the separate buttons; theme and New Recipe always do', () => {
  const style = document.createElement('style');
  style.textContent = ['styles', 'moreActionsMenu', 'appHeaderMenu']
    .map((name) => readFileSync(new URL(`../src/${name}.css`, import.meta.url), 'utf8'))
    .join('\n');
  document.head.append(style);
  try {
    const shownAt = (width) => {
      // Rendered again each time: happy-dom keeps an element's computed style over a resize.
      cleanup();
      window.happyDOM.setViewport({ width });
      show();
      // The buttons on the row, by name: a role query would leave out the hidden ones.
      const named = (name) =>
        [...document.querySelectorAll('.nav-actions > button')].find(
          (b) => (b.getAttribute('aria-label') ?? b.textContent) === name
        );
      const shown = (el) => window.getComputedStyle(el).display !== 'none';
      return {
        separate: LABELS.map((name) => shown(named(name))),
        more: shown(document.querySelector('.nav-actions > .narrow-only')),
        always: ['Toggle color theme', 'New Recipe'].map((name) => shown(named(name))),
      };
    };
    const all = (value) => LABELS.map(() => value);
    assert.deepEqual(shownAt(720), { separate: all(false), more: true, always: [true, true] });
    assert.deepEqual(shownAt(721), { separate: all(true), more: false, always: [true, true] });
  } finally {
    style.remove();
  }
});

test('the header and the footer say in plain words where recipes are saved', () => {
  const where = (storageMode, isDemo = false) => {
    cleanup();
    show({ storageMode, isDemo });
    render(h(AppFooter, { storageMode, isDemo }));
    return [document.querySelector('.storage-badge').textContent, document.querySelector('.app-footer p').textContent];
  };
  assert.deepEqual(where('cosmos'), ['Saved to your account', 'RecipeVault · Recipes are saved to your account']);
  assert.deepEqual(where('postgres'), ['Saved to your account', 'RecipeVault · Recipes are saved to your account']);
  assert.deepEqual(where('browser-local'), [
    'Saved in this browser',
    'RecipeVault · Recipes are saved only in this browser',
  ]);
  assert.deepEqual(where('browser-local', true), [
    'Demo',
    'RecipeVault demo · Recipes are saved only in this browser',
  ]);
  assert.equal(where('local-file')[1], 'RecipeVault · Recipes are saved on the computer that runs the recipe service');
});

test('the hidden file input is no Tab stop, and the Import button opens it', () => {
  const { calls, input } = show();
  assert.equal(input.tabIndex, -1);
  assert.equal(input.disabled, false);
  // A browser sends a focused button a click for Enter and Space.
  screen.getByRole('button', { name: 'Import recipes' }).focus();
  fireEvent.click(document.activeElement);
  assert.deepEqual(calls, ['choose file']);
});

test('the restore dialog gives focus back to what opened it: the button, or More', () => {
  const Host = () => {
    const [open, setOpen] = useState(false);
    return h(
      'div',
      null,
      h(AppHeader, headerProps([], { onRestoreSamples: () => setOpen(true) })),
      open && h(RestoreSamplesModal, { busy: false, errorMessage: null, onRestore: () => setOpen(false), onClose: () => setOpen(false) })
    );
  };
  render(h(Host));
  const restore = screen.getByRole('button', { name: 'Restore sample recipes' });
  restore.focus();
  fireEvent.click(restore);
  fireEvent.click(screen.getByRole('button', { name: 'Add back missing samples' }));
  assert.ok(document.activeElement === restore);
  fireEvent.click(more());
  fireEvent.click(screen.getByRole('menuitem', { name: 'Restore sample recipes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add back missing samples' }));
  assert.ok(document.activeElement === more());
});
