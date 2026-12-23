// Two tabs of the demo or the local preview share one localStorage: a change made in one must not
// put back what the other has changed or deleted since this one read the recipes.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { deleteRecipe, loadRecipes, updateRecipe } from '../src/api/recipesApi.ts';

const KEY = 'recipe-vault.recipes.v3.tab-user';
const stored = () => JSON.parse(localStorage.getItem(KEY));
const recipe = (id, extra = {}) => ({
  id,
  userId: 'tab-user',
  title: id,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: [{ id: 'i1', amount: '1', unit: 'cup', item: 'rice' }],
  steps: ['Cook.'],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});
/** What the other tab stores. */
const otherTab = (...recipes) => localStorage.setItem(KEY, JSON.stringify(recipes));
const mine = async (id) => (await loadRecipes('browser-local')).recipes.find((r) => r.id === id);

beforeEach(() => {
  setCurrentSession({ userId: 'tab-user', provider: 'local-preview', storage: 'browser-local' });
  otherTab(recipe('soup'), recipe('bread'));
});

test("a favorite keeps the other tab's edit of the same recipe", async () => {
  const seen = await mine('soup');
  otherTab(recipe('soup', { title: 'Better soup', notes: 'More salt' }), recipe('bread'));
  const { recipe: saved } = await updateRecipe('soup', { favorite: true }, seen, 'browser-local');
  assert.deepEqual([saved.title, saved.notes, saved.favorite], ['Better soup', 'More salt', true]);
  assert.deepEqual([stored()[0].title, stored()[0].favorite], ['Better soup', true]);
});

test('the form, which sends every field, writes only those the user changed', async () => {
  const seen = await mine('soup');
  otherTab(recipe('soup', { notes: 'More salt', imageUrl: 'https://example.com/soup.jpg' }), recipe('bread'));
  const { id, userId, createdAt, updatedAt, ...fields } = seen;
  // The form sends '' for a link that was never there.
  await updateRecipe('soup', { ...fields, imageUrl: '', sourceUrl: '', title: 'Rice soup' }, seen, 'browser-local');
  const [soup] = stored();
  assert.deepEqual([soup.title, soup.notes, soup.imageUrl], ['Rice soup', 'More salt', 'https://example.com/soup.jpg']);
  assert.deepEqual(soup.ingredients, recipe('soup').ingredients);
});

test('a link that the user emptied is removed', async () => {
  otherTab(recipe('soup', { imageUrl: 'https://example.com/soup.jpg' }));
  const seen = await mine('soup');
  await updateRecipe('soup', { imageUrl: '' }, seen, 'browser-local');
  assert.equal((await mine('soup')).imageUrl, undefined);
});

test('changing a recipe the other tab deleted is answered 404 and does not bring it back', async () => {
  const seen = await mine('soup');
  otherTab(recipe('bread'), recipe('new'));
  await assert.rejects(updateRecipe('soup', { rating: 4 }, seen, 'browser-local'), { name: 'ApiError', status: 404 });
  assert.deepEqual(stored().map((r) => r.id), ['bread', 'new']);
});

test('deleting it is answered 404 too, and leaves the rest', async () => {
  await loadRecipes('browser-local');
  otherTab(recipe('bread'), recipe('new'));
  await assert.rejects(deleteRecipe('soup', 'browser-local'), { name: 'ApiError', status: 404 });
  await deleteRecipe('bread', 'browser-local');
  assert.deepEqual(stored().map((r) => r.id), ['new']);
});
