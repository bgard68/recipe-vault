// Every window that a click beside it closes: a text selection dragged out of it, which ends in a
// click on the backdrop, leaves it open.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';

// Components import their own stylesheet, which Node cannot load.
registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context),
});
const { DeleteAllDataModal } = await import('../src/components/DeleteAllDataDialog.tsx');
const { DemoAccountDialog } = await import('../src/components/DemoAccountDialog.tsx');
const { MealPlanDialog } = await import('../src/components/MealPlanDialog.tsx');
const { RecipeDetailModal } = await import('../src/components/RecipeDetailModal.tsx');
const { RecipeFormModal } = await import('../src/components/RecipeFormModal.tsx');
const { RestoreSamplesModal } = await import('../src/components/RestoreSamplesModal.tsx');
const { SecurityModal } = await import('../src/components/SecurityModal.tsx');
const { ShareRecipeDialog } = await import('../src/components/ShareRecipeDialog.tsx');
const { ShoppingListClearDialog } = await import('../src/components/ShoppingListClearDialog.tsx');

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const nothing = () => {};
const RECIPE = {
  id: 'r1', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy', prepTime: 5, cookTime: 10,
  servings: 2, rating: 0, favorite: false, tags: [], ingredients: [], steps: [], notes: '', imageUrl: '', sourceUrl: '',
};

const SESSION = {
  userId: 'one', email: 'one@example.test', displayName: 'One', provider: 'entra-external-id', storage: 'cosmos',
  tokenExpiresAt: null,
};

const WINDOWS = {
  account: (onClose) =>
    h(SecurityModal, { session: SESSION, onClose, onRefreshToken: async () => null, onSessionUpdated: nothing, onSignOut: nothing, onDeleteAllData: nothing }),
  'recipe form': (onClose) => h(RecipeFormModal, { initial: null, saving: false, onCancel: onClose, onSubmit: async () => {} }),
  'recipe window': (onClose) =>
    h(RecipeDetailModal, { recipe: RECIPE, onClose, onEdit: nothing, onDuplicate: nothing, onDelete: async () => {}, onToggleFavorite: nothing, onRate: nothing }),
  'delete data': (onClose) => h(DeleteAllDataModal, { busy: false, errorMessage: null, onConfirm: nothing, onClose }),
  'demo account': (onClose) => h(DemoAccountDialog, { onClose, onSignIn: nothing, onDeleteAllData: nothing }),
  'meal plan': (onClose) => h(MealPlanDialog, { title: 'Plan', onClose }, 'text'),
  'restore samples': (onClose) => h(RestoreSamplesModal, { busy: false, errorMessage: null, onRestore: nothing, onClose }),
  share: (onClose) => h(ShareRecipeDialog, { recipe: RECIPE, onClose }),
  'clear shopping list': (onClose) => h(ShoppingListClearDialog, { count: 2, onConfirm: nothing, onClose }),
};

/** What a browser sends: a press and a release on two elements click their nearest common one. */
function drag(from, to, clicked) {
  fireEvent.mouseDown(from);
  fireEvent.mouseUp(to);
  fireEvent.click(clicked);
}

for (const [name, build] of Object.entries(WINDOWS)) {
  test(`${name}: only a press and a click on the backdrop close it`, () => {
    globalThis.fetch = () => new Promise(nothing); // The share window asks whether it is on.
    let closed = 0;
    render(build(() => (closed += 1)));
    const backdrop = screen.queryByRole('dialog') ?? screen.getByRole('alertdialog');
    const heading = backdrop.querySelector('h2');

    drag(heading, backdrop, backdrop);
    assert.equal(closed, 0, 'a selection dragged out of it');
    drag(heading, heading, heading);
    assert.equal(closed, 0, 'a click inside it');
    // Without a press, as assistive technology clicks: the click inside is over and forgotten.
    fireEvent.click(backdrop);
    assert.equal(closed, 1);
    drag(backdrop, backdrop, backdrop);
    assert.equal(closed, 2);
  });
}

test('while it is busy, a click on the backdrop closes neither the delete nor the restore window', () => {
  let closed = 0;
  const onClose = () => (closed += 1);
  render(h(DeleteAllDataModal, { busy: true, errorMessage: null, onConfirm: nothing, onClose }));
  render(h(RestoreSamplesModal, { busy: true, errorMessage: null, onRestore: nothing, onClose }));
  for (const backdrop of screen.getAllByRole('dialog')) drag(backdrop, backdrop, backdrop);
  assert.equal(closed, 0);
});
