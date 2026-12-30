// Send: the plain text of a list, a recipe and a planned week, and giving it, or a link the user made, to
// the device's share menu.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { MealPlanView } from '../src/components/MealPlanView.tsx';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';
import { ShareRecipeDialog } from '../src/components/ShareRecipeDialog.tsx';
import { ShoppingListView } from '../src/components/ShoppingListView.tsx';
import { dayOf, formatDay, weekOf } from '../src/utils/calendarDays.ts';
import { recipeMessage, shoppingListMessage, weekMessage } from '../src/utils/messageText.ts';

const noop = () => undefined;
const realConsoleError = console.error;
const realFetch = globalThis.fetch;
let sent;
let notes;
const notify = (message) => notes.push(message);

/** A share menu that ends as `outcome` does; without one, a browser that has no menu. */
function shareMenu(outcome) {
  const share = async (data) => {
    sent.push(data);
    return outcome();
  };
  Object.defineProperty(navigator, 'share', { configurable: true, value: outcome ? share : undefined });
}
const refusing = (name) => () => Promise.reject(new DOMException('no', name));

beforeEach(() => {
  sent = [];
  notes = [];
  shareMenu(async () => undefined);
});
afterEach(() => {
  cleanup();
  delete navigator.share;
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
});

const SOUP = {
  id: 'soup', title: 'Leek  soup', description: 'Secret family story', category: 'Dinner', difficulty: 'Easy',
  prepTime: 5, cookTime: 10, servings: 4, rating: 5, favorite: true, tags: ['warm'],
  ingredients: [
    { id: 'a', amount: '2', unit: 'cups', item: 'leeks' },
    { id: 'b', amount: '', unit: '', item: 'salt' },
  ],
  steps: ['Chop the leeks.\nWash them.', 'Boil.'],
  notes: 'My own note', sourceUrl: 'https://example.com/soup', createdAt: '', updatedAt: '',
};
const item = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const doc = (value) => ({ value, status: 'ready', saving: false, problem: null, update: noop, reload: noop });

const button = (name) => screen.getByRole('button', { name });
const showList = (items) => render(h(ShoppingListView, { list: doc({ items }), recipes: [], recipesReady: true, onAddRecipes: noop, notify }));
const showRecipe = (recipe = SOUP) =>
  render(h(RecipeDetailModal, { recipe, notify, onClose: noop, onEdit: noop, onDuplicate: noop, onDelete: async () => undefined, onToggleFavorite: noop, onRate: noop }));
const showPlan = (entries) =>
  render(h(MealPlanView, { plan: doc({ entries }), recipes: [SOUP], recipesReady: true, onOpenRecipe: noop, onAddToShoppingList: noop, notify }));

test('a list is what is left to buy, under its name', () => {
  const items = [item('beef', { amount: '2', unit: 'lb' }), item('milk', { checked: true }), item('salt')];
  assert.equal(shoppingListMessage({ items }), 'Shopping list\n\n- 2 lb beef\n- salt');
});

test('a recipe has its ingredients and numbered steps, each on one line, and nothing private', () => {
  assert.equal(
    recipeMessage(SOUP, 4),
    'Leek soup\n4 servings\n\nIngredients\n- 2 cups leeks\n- salt\n\nDirections\n1. Chop the leeks. Wash them.\n2. Boil.'
  );
});

test('a recipe for other servings has the amounts for them, and says what was not scaled', () => {
  const recipe = { ...SOUP, ingredients: [...SOUP.ingredients, { id: 'c', amount: 'a few', unit: '', item: 'eggs or 2 yolks' }] };
  const text = recipeMessage(recipe, 8);
  assert.ok(text.startsWith('Leek soup\n8 servings\nAmounts are scaled from 4 servings. Times and amounts in the directions are not.\n\n'), text);
  assert.ok(text.includes('\n- 4 cups leeks\n- salt\n- a few eggs or 2 yolks (not scaled)\n'), text);
});

test('a recipe without ingredients or steps has no empty headings', () => {
  assert.equal(recipeMessage({ ...SOUP, ingredients: [], steps: [] }, 1), 'Leek soup\n1 serving\nAmounts are scaled from 4 servings.');
});

test('a week is told day by day, without the days that have nothing', () => {
  const week = weekOf('2027-03-10', 1);
  const entries = [
    { id: '1', date: '2027-03-12', recipeId: 'soup', title: 'Old name', servings: 1 },
    { id: '2', date: '2027-03-10', recipeId: 'pie', title: 'Pie', servings: 6 },
  ];
  const titleOf = (entry) => (entry.recipeId === 'soup' ? 'Leek soup' : entry.title);
  assert.equal(
    weekMessage(week, entries, titleOf, 'en-US'),
    'Meal plan: Monday, March 8 to Sunday, March 14\n\nWednesday, March 10\n- Pie, 6 servings\n\nFriday, March 12\n- Leek soup, 1 serving'
  );
});

test('the shopping list is sent as text only, and nothing is said about it', async () => {
  showList([item('salt'), item('milk', { checked: true })]);
  fireEvent.click(button('Send'));
  await waitFor(() => assert.deepEqual(sent, [{ text: 'Shopping list\n\n- salt' }]));
  assert.deepEqual(notes, []);
});

test('with everything checked off there is nothing to send', () => {
  showList([item('milk', { checked: true })]);
  assert.equal(button('Send').disabled, true);
});

test('a recipe is sent for the servings chosen in its window', async () => {
  showRecipe();
  fireEvent.click(button('Increase servings'));
  fireEvent.click(button('Send recipe'));
  await waitFor(() => assert.deepEqual(sent, [{ text: recipeMessage(SOUP, 5) }]));
});

test('the week on screen is sent, and one with nothing planned cannot be', async () => {
  const today = dayOf(new Date());
  showPlan([{ id: '1', date: today, recipeId: 'soup', title: 'Old name', servings: 3 }]);
  fireEvent.click(button('Send this week'));
  await waitFor(() => assert.equal(sent.length, 1));
  const day = formatDay(today, 'withoutYear', navigator.language);
  assert.ok(sent[0].text.endsWith(`\n\n${day}\n- Leek soup, 3 servings`), sent[0].text);
  fireEvent.click(button('Next week'));
  assert.equal(button('Send this week').disabled, true);
});

test('a browser without a share menu offers no Send anywhere', () => {
  shareMenu(null);
  showList([item('salt')]);
  showRecipe();
  showPlan([]);
  assert.equal(screen.queryAllByRole('button', { name: /^Send/ }).length, 0);
});

/** The Share recipe window of a recipe that is not shared yet. */
async function openShareWindow() {
  setCurrentSession({ userId: 'one' });
  const answer = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (_url, { method }) => answer(method === 'POST' ? { token: 'A'.repeat(43) } : { shared: false });
  render(h(ShareRecipeDialog, { recipe: SOUP, onClose: noop }));
  await screen.findByRole('button', { name: 'Create a link' });
}

test('a shared link is sent only after the user made one, and a failure is said in its window', async () => {
  await openShareWindow();
  assert.equal(screen.queryByRole('button', { name: 'Send link' }), null);
  fireEvent.click(button('Create a link'));
  fireEvent.click(await screen.findByRole('button', { name: 'Send link' }));
  assert.ok(screen.getByText('Sharing is on. Copy or send the link now: it is shown only this once.'));
  await waitFor(() => assert.deepEqual(sent, [{ url: `http://localhost/#share=${'A'.repeat(43)}` }]));

  console.error = noop; // The failure this test causes is logged by design.
  shareMenu(refusing('NotAllowedError'));
  fireEvent.click(button('Send link'));
  assert.equal((await screen.findByText('The share menu could not be opened.')).getAttribute('role'), 'status');
});

test('without a share menu a new link can still be copied, and Send link is not offered', async () => {
  shareMenu(null);
  await openShareWindow();
  fireEvent.click(button('Create a link'));
  await screen.findByRole('button', { name: 'Copy link' });
  assert.ok(screen.getByText('Sharing is on. Copy the link now: it is shown only this once.'));
  assert.equal(screen.queryByRole('button', { name: 'Send link' }), null);
});

for (const name of ['AbortError', 'InvalidStateError']) {
  test(`${name}: a menu that was closed, or is open already, is no failure`, async () => {
    const logged = [];
    console.error = (...args) => logged.push(args);
    shareMenu(refusing(name));
    showList([item('salt')]);
    fireEvent.click(button('Send'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sent.length, 1);
    assert.deepEqual([notes, logged], [[], []]);
  });
}

test('a menu that cannot be opened is said, and logged', async () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  shareMenu(refusing('NotAllowedError'));
  showList([item('salt')]);
  fireEvent.click(button('Send'));
  await waitFor(() => assert.deepEqual(notes, ['The share menu could not be opened.']));
  assert.equal(logged.length, 1);
});
