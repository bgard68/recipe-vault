// Ticks and chosen servings outlive the recipe window, stay on the row they were put on after an
// edit, and are gone when the session ends. Memory only: nothing reaches the browser's storage.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeDetailModal } from '../src/components/RecipeDetailModal.tsx';
import { useCookingMemory } from '../src/hooks/useCookingMemory.ts';

afterEach(cleanup);

const nothing = () => {};
const ingredient = (id, amount, item) => ({ id, amount, unit: 'cup', item });
const SOUP = {
  id: 'soup', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy', prepTime: 5, cookTime: 10,
  servings: 2, rating: 0, favorite: false, tags: [], notes: '', imageUrl: '', sourceUrl: '',
  ingredients: [ingredient('a', '1', 'stock'), ingredient('b', '2', 'peas'), ingredient('c', '1', 'cream')],
  steps: ['Chop', 'Stir', 'Boil', 'Stir'],
};
const STEW = { ...SOUP, id: 'stew', title: 'Stew' };

/** As App does it: the memory belongs to the user, the window comes and goes. */
function Host({ userId = 'u1', recipe }) {
  // null is nobody signed in, as undefined is in App; here undefined means the usual user.
  const cookingMemory = useCookingMemory(userId ?? undefined);
  if (!recipe || !userId) return null;
  return h(RecipeDetailModal, {
    recipe, cookingMemory, onClose: nothing, onEdit: nothing, onDuplicate: nothing, onDelete: async () => {},
    onToggleFavorite: nothing, onRate: nothing,
  });
}
function start(recipe) {
  const { rerender } = render(h(Host, { recipe }));
  return (props) => rerender(h(Host, props));
}

const boxes = () => [...document.querySelectorAll('input[name="ingredientDone"]')];
const steps = () => [...document.querySelectorAll('.step-row')];
const tickedIngredients = () => boxes().filter((b) => b.checked).map((b) => b.closest('li').textContent.trim());
const tickedSteps = () => steps().flatMap((s, i) => (s.getAttribute('aria-pressed') === 'true' ? [i] : []));
const servings = () => document.querySelector('.scaler-controls strong').textContent;
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));

test('ticks and servings are still there when the recipe is opened again, and are its own', () => {
  const show = start(SOUP);
  fireEvent.click(boxes()[1]);
  fireEvent.click(steps()[0]);
  fireEvent.click(steps()[3]);
  press('Increase servings');
  show({ recipe: null });
  show({ recipe: STEW });
  assert.deepEqual([tickedIngredients(), tickedSteps(), servings()], [[], [], '2']);
  show({ recipe: null });
  show({ recipe: { ...SOUP, ingredients: [...SOUP.ingredients], steps: [...SOUP.steps] } });
  assert.deepEqual([tickedIngredients(), tickedSteps(), servings()], [['3 cups peas'], [0, 3], '3']);
});

test('nothing is written to the browser storage or the address', () => {
  start(SOUP);
  const before = window.location.href;
  fireEvent.click(boxes()[0]);
  fireEvent.click(steps()[0]);
  assert.deepEqual([localStorage.length, sessionStorage.length, window.location.href], [0, 0, before]);
});

test('when the session ends all is forgotten, for the same user and for another', () => {
  const show = start(SOUP);
  for (const [during, after] of [[null, 'u1'], ['u2', 'u2'], ['u1', 'u1']]) {
    fireEvent.click(boxes()[0]);
    fireEvent.click(steps()[0]);
    press('Increase servings');
    show({ userId: during, recipe: null });
    show({ userId: after, recipe: SOUP });
    assert.deepEqual([tickedIngredients(), tickedSteps(), servings()], [[], [], '2'], `${during}, then ${after}`);
  }
});

test('after an edit a tick follows its ingredient, and goes when that was changed or removed', () => {
  const show = start(SOUP);
  for (const box of boxes()) fireEvent.click(box);
  show({ recipe: null });
  // The stored ids stay with the place in the list, so only the text tells the ingredients apart.
  const edited = [ingredient('a', '1', 'cream'), ingredient('b', '3', 'peas'), ingredient('c', '1', 'milk')];
  show({ recipe: { ...SOUP, ingredients: edited } });
  assert.deepEqual(tickedIngredients(), ['1 cup cream']);
  fireEvent.click(boxes()[2]);
  assert.deepEqual(tickedIngredients(), ['1 cup cream', '1 cup milk']);
});

test('after an edit a step that occurs twice loses its tick rather than pass it to the other one', () => {
  const show = start(SOUP);
  fireEvent.click(steps()[0]);
  fireEvent.click(steps()[1]);
  show({ recipe: { ...SOUP, steps: ['Peel', 'Chop', 'Boil', 'Stir'] } });
  assert.deepEqual(tickedSteps(), [1]);
});

test('other servings in the recipe itself start both lists and the servings afresh', () => {
  const show = start(SOUP);
  fireEvent.click(boxes()[0]);
  fireEvent.click(steps()[0]);
  press('Increase servings');
  show({ recipe: { ...SOUP, servings: 6 } });
  assert.deepEqual([tickedIngredients(), tickedSteps(), servings()], [[], [], '6']);
});

test('while the servings differ from the recipe\'s own, a line above the steps and notes says what their amounts are for', () => {
  const show = start(SOUP);
  const line = () => screen.queryByText(/^Any amounts below/);
  assert.equal(line(), null);
  press('Increase servings');
  assert.equal(line().textContent, 'Any amounts below are for 2 servings.');
  assert.ok(line().nextElementSibling.matches('.steps-list'), 'right above the steps');
  assert.equal(line().closest('.no-print'), null, 'printed too');
  press('Decrease servings');
  assert.equal(line(), null);

  show({ recipe: { ...SOUP, servings: 1 } });
  press('Increase servings');
  assert.equal(line().textContent, 'Any amounts below are for 1 serving.');
  show({ recipe: { ...SOUP, servings: 1, steps: [], notes: 'Add 1 cup of water.' } });
  assert.ok(line(), 'the notes have amounts too');
  show({ recipe: { ...SOUP, servings: 1, steps: [], notes: '' } });
  assert.equal(line(), null, 'neither steps nor notes, no line');
});

test('Uncheck all is there once something is ticked, clears its own list and leaves focus on its heading', () => {
  const show = start(SOUP);
  assert.equal(screen.queryByText('Uncheck all'), null);
  fireEvent.click(boxes()[0]);
  fireEvent.click(steps()[0]);

  const button = screen.getByRole('button', { name: 'Uncheck all ingredients' });
  assert.equal(button.textContent, 'Uncheck all');
  button.focus();
  fireEvent.click(button);
  assert.deepEqual([tickedIngredients(), tickedSteps()], [[], [0]]);
  assert.equal(button.isConnected, false);
  assert.equal(document.activeElement.textContent, 'Ingredients');

  press('Uncheck all steps');
  assert.deepEqual(tickedSteps(), []);
  assert.equal(document.activeElement.textContent, 'Directions');
  assert.equal(document.activeElement.getAttribute('tabindex'), '-1');
  show({ recipe: null });
  show({ recipe: SOUP });
  assert.deepEqual([tickedIngredients(), tickedSteps()], [[], []]);
});
