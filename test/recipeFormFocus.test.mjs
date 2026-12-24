// Where the recipe form puts the keyboard focus after a row is removed and after a link is refused,
// and that a refused link's message is at, and tied to, its own field.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';

afterEach(cleanup);

const row = (item) => ({ id: item, amount: '', unit: '', item });
const RECIPE = {
  id: 'recipe-1',
  userId: 'user-1',
  title: 'Pancakes',
  description: '',
  category: 'Breakfast',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags: [],
  ingredients: ['flour', 'sugar', 'oil'].map(row),
  steps: ['Mix', 'Rest', 'Fry'],
  notes: '',
  imageUrl: '',
  sourceUrl: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function renderForm() {
  const saved = [];
  render(
    h(RecipeFormModal, {
      initial: RECIPE,
      saving: false,
      onCancel: () => undefined,
      onSubmit: async (input) => {
        saved.push(input);
      },
    })
  );
  return { saved };
}

/** Whether pressing Enter on the button, or holding it (`repeat`), is kept from pressing it. */
function enterIsPrevented(button, repeat) {
  const event = createEvent.keyDown(button, { key: 'Enter', repeat });
  fireEvent(button, event);
  return event.defaultPrevented;
}

// Names and booleans only: a failing assert.equal on DOM nodes makes node:assert walk the whole DOM.
const LISTS = [
  { kind: 'ingredient', input: 'ingredientItem', left: [['flour', 'oil'], ['flour'], ['']], add: 'Add ingredient' },
  { kind: 'step', input: 'step', left: [['Mix', 'Fry'], ['Mix'], ['']], add: 'Add step' },
];

for (const { kind, input, left, add } of LISTS) {
  const values = () => [...document.querySelectorAll(`[name="${input}"]`)].map((el) => el.value);
  const removeButtons = () => screen.getAllByRole('button', { name: new RegExp(`^Remove ${kind}`) });
  const remove = (index) => {
    removeButtons()[index].focus(); // A real click does this; fireEvent.click alone does not.
    fireEvent.click(removeButtons()[index]);
  };
  const focusedRow = () => removeButtons().indexOf(document.activeElement);

  test(`removing one ${kind} moves focus to the next remove button, else the previous, else Add`, () => {
    renderForm();
    remove(1);
    assert.deepEqual([values(), focusedRow()], [left[0], 1], 'the next row took its place');
    remove(1);
    assert.deepEqual([values(), focusedRow()], [left[1], 0], 'there was no next row');
    remove(0);
    assert.deepEqual(values(), left[2]);
    assert.equal(document.activeElement.textContent.trim(), add);
    assert.deepEqual(
      [enterIsPrevented(document.activeElement, false), enterIsPrevented(document.activeElement, true)],
      [false, true],
      'the Enter still held from removing the only row does not add rows'
    );
  });

  test(`a held Enter key does not go on to remove the next ${kind}`, () => {
    renderForm();
    const [first] = removeButtons();
    assert.deepEqual([enterIsPrevented(first, false), enterIsPrevented(first, true)], [false, true]);
  });
}

test('Add to ingredients hands the focus to the button that opens the box, which ignores a held Enter', () => {
  renderForm();
  fireEvent.click(screen.getByRole('button', { name: 'Quick paste list' }));
  fireEvent.change(document.querySelector('[name="bulkIngredients"]'), { target: { value: '1 egg' } });
  const append = screen.getByRole('button', { name: 'Add to ingredients' });
  append.focus(); // A real click does this; fireEvent.click alone does not.
  fireEvent.click(append);
  assert.equal(document.activeElement.textContent, 'Quick paste list');
  assert.deepEqual(
    [enterIsPrevented(document.activeElement, false), enterIsPrevented(document.activeElement, true)],
    [false, true]
  );
});

test('Add to ingredients with nothing to add keeps the focus where it is', () => {
  renderForm();
  fireEvent.click(screen.getByRole('button', { name: 'Quick paste list' }));
  const append = screen.getByRole('button', { name: 'Add to ingredients' });
  append.focus();
  fireEvent.click(append);
  assert.ok(document.activeElement === append);
});

const field = (name) => document.querySelector(`input[name="${name}"]`);
const type = (name, value) => fireEvent.change(field(name), { target: { value } });
const submit = () => fireEvent.submit(document.querySelector('form'));
/** The text the field's aria-describedby points at, '' when it points at nothing. */
const description = (name) =>
  document.getElementById(field(name).getAttribute('aria-describedby') ?? '')?.textContent ?? '';
const isMarked = (name) => field(name).getAttribute('aria-invalid') === 'true';
const PHOTO = 'Photo URL must start with https:// - http links are not accepted.';
const SOURCE = 'Source URL must start with https:// - http links are not accepted.';

for (const [name, label, message] of [
  ['imageUrl', 'Photo URL (optional)', PHOTO],
  ['sourceUrl', 'Source URL (optional)', SOURCE],
]) {
  test(`a refused ${name} is marked, described by its message and focused, each time Save fails`, async () => {
    const { saved } = renderForm();
    assert.deepEqual([isMarked(name), description(name)], [false, '']);
    type(name, 'http://example.com/a');
    submit();
    await screen.findByText(message);
    assert.ok(isMarked(name));
    assert.equal(description(name), message);
    await waitFor(() => assert.ok(document.activeElement === field(name)));
    assert.ok(screen.getByLabelText(label) === field(name), 'the message is not part of its name');

    field('title').focus();
    submit();
    await waitFor(() => assert.ok(document.activeElement === field(name)));

    type(name, 'https://example.com/a');
    assert.deepEqual([isMarked(name), description(name)], [false, '']);
    submit();
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0][name], 'https://example.com/a');
  });
}

test('two refused links are both marked; focus goes to the first and stays while it is corrected', async () => {
  renderForm();
  type('imageUrl', 'http://example.com/a.jpg');
  type('sourceUrl', 'http://example.com/a');
  submit();
  await waitFor(() => assert.ok(document.activeElement === field('imageUrl')));
  assert.deepEqual([description('imageUrl'), description('sourceUrl')], [PHOTO, SOURCE]);
  type('imageUrl', 'https://example.com/a.jpg');
  assert.ok(document.activeElement === field('imageUrl'));
  assert.deepEqual([isMarked('imageUrl'), isMarked('sourceUrl')], [false, true]);
});
