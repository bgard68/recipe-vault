// Dragging ingredients by their grips in the recipe form: where a row lands, every way a drag can
// end without a drop, and the tap that shows the arrows. The browser's part (real capture, scrolling
// at the edge, what is in view) is in e2e/ingredientDrag.spec.ts.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { scrollNearEdge } from '../src/utils/rowDragLayout.ts';
import { readRules } from './support/stylesheet.mjs';

// The DOM here has no layout, so the rows get one: under each other from the top of the list, 10px
// apart, each as high as its unit says. The list itself starts at LIST_TOP on the screen.
const LIST_TOP = 100;
const GAP = 10;
const rows = () => [...document.querySelectorAll('.ingredient-edit-row')];
const heightOf = (row) => Number(row.querySelector('input[name="ingredientUnit"]').value);
const topOf = (row) => rows().slice(0, rows().indexOf(row)).reduce((top, above) => top + heightOf(above) + GAP, 0);
const isRow = (el) => el.classList.contains('ingredient-edit-row');
const isList = (el) => el.classList.contains('ingredient-list');
const listHeight = () => topOf(rows().at(-1)) + heightOf(rows().at(-1));

// Replaced for this whole file, which runs in a process of its own.
Object.defineProperties(HTMLElement.prototype, {
  offsetTop: { get() { return isRow(this) ? topOf(this) : 0; } },
  offsetHeight: { get() { return isRow(this) ? heightOf(this) : isList(this) ? listHeight() : 0; } },
  getBoundingClientRect: {
    value() { return isList(this) ? new DOMRect(0, LIST_TOP, 300, listHeight()) : new DOMRect(0, 0, 0, 0); },
  },
});
window.confirm = () => false;

let lastFrame = 0;
const frames = new Map(); // the animation frames asked for, neither run nor cancelled
globalThis.requestAnimationFrame = (callback) => {
  frames.set(++lastFrame, callback);
  return lastFrame;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);

const listening = new Set(); // the window's listeners that a signal can remove, and has not yet
const addListener = window.addEventListener.bind(window);
window.addEventListener = (type, listener, options) => {
  if (options?.signal) {
    listening.add(type);
    options.signal.addEventListener('abort', () => listening.delete(type));
  }
  addListener(type, listener, options);
};

afterEach(() => {
  cleanup();
  frames.clear();
  listening.clear();
});

/** The item, and the row's height as its unit. */
const FLOUR = { id: 'dup', amount: '1', unit: '40', item: 'flour' };
const SUGAR = { id: 'dup', amount: '2', unit: '100', item: 'sugar' };
const OIL = { id: 'ing-3', amount: '3', unit: '40', item: 'olive oil' };
const EGGS = { id: 'ing-4', amount: '4', unit: '40', item: 'eggs' };
const ALL = [FLOUR, SUGAR, OIL, EGGS]; // tops: 0, 50, 160, 210; middles: 20, 100, 180, 230

function editForm(...ingredients) {
  const saved = [];
  const closed = [];
  const initial = {
    id: 'recipe-1', userId: 'user-1', title: 'Pancakes', description: '', category: 'Breakfast', difficulty: 'Easy',
    prepTime: 5, cookTime: 10, servings: 2, rating: 0, favorite: false, tags: [], ingredients, steps: ['Mix'],
    notes: '', imageUrl: '', sourceUrl: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const { unmount } = render(
    h(RecipeFormModal, {
      initial,
      saving: false,
      onCancel: () => closed.push('cancel'),
      onSubmit: async (input) => {
        saved.push(input);
      },
    })
  );
  return { saved, closed, unmount };
}

const items = () => [...document.querySelectorAll('input[name="ingredientItem"]')].map((input) => input.value);
const button = (name) => screen.getByRole('button', { name });
const grip = (item) => button(`Reorder ${item}`);
const announced = () => document.querySelector('.form-section [aria-live="polite"]').textContent;
const focusedName = () => document.activeElement?.getAttribute('aria-label');
const shifts = () => rows().map((row) => row.style.transform);
const nextFrame = () => act(() => {
  const waiting = [...frames.values()];
  frames.clear();
  for (const callback of waiting) callback(performance.now());
});

/** A pointer event of one finger or button; y is counted from the top of the list. */
const pointer = (y, more) => ({ pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 5, clientY: LIST_TOP + y, ...more });
/** Takes a row by its grip, at its middle, and drags it to y without letting go. */
function drag(item, y) {
  const held = grip(item);
  const row = held.closest('.ingredient-edit-row');
  fireEvent.pointerDown(held, pointer(topOf(row) + heightOf(row) / 2));
  fireEvent.pointerMove(held, pointer(y));
  nextFrame();
  return held;
}
const letGo = (held, y) => fireEvent.pointerUp(held, pointer(y, { buttons: 0 }));

function assertDragIsOver() {
  assert.deepEqual(shifts().filter((shift) => shift !== ''), []);
  assert.equal(document.querySelectorAll('[data-dragged], [data-dragging]').length, 0);
  assert.equal(frames.size, 0, 'an animation frame is left');
  assert.deepEqual([...listening], [], 'a listener is left');
}

test('a dropped row takes its new position, is announced and highlighted, and is saved there', async () => {
  const { saved } = editForm(...ALL);
  const flourInput = document.querySelector('input[name="ingredientItem"]');
  letGo(drag('flour', 185), 185);
  assert.deepEqual(items(), ['sugar', 'olive oil', 'flour', 'eggs']);
  assert.ok(document.querySelectorAll('input[name="ingredientItem"]')[2] === flourInput, 'the row kept its own text box');
  assert.equal(announced(), 'Flour moved to position 3 of 4');
  assert.deepEqual(rows().map((row) => row.getAttribute('data-moved')), [null, null, 'odd', null]);
  assert.equal(focusedName(), 'Reorder flour');
  assertDragIsOver();
  fireEvent.click(button('Save Changes'));
  await waitFor(() => assert.equal(saved.length, 1));
  assert.deepEqual(saved[0].ingredients, [SUGAR, OIL, FLOUR, EGGS]);
});

test('during the drag the row follows and the passed ones make room, but the order waits for the drop', () => {
  editForm(...ALL);
  const held = drag('sugar', 185);
  assert.ok(held.hasPointerCapture(1), 'the grip hears of the pointer outside the window too');
  // Held at 100, so 85 down. The row under it moves up by sugar's height and the gap.
  assert.deepEqual(shifts(), ['', 'translateY(85px)', 'translateY(-110px)', '']);
  fireEvent.pointerMove(held, pointer(15));
  nextFrame();
  assert.deepEqual(shifts(), ['translateY(110px)', 'translateY(-50px)', '', ''], 'sugar stops at the top of the list');
  assert.deepEqual(items(), ['flour', 'sugar', 'olive oil', 'eggs']);
  assert.equal(announced(), '');
});

test('a row is passed at its middle, however high it is', () => {
  editForm(...ALL);
  letGo(drag('flour', 99), 99);
  assert.deepEqual(items(), ['flour', 'sugar', 'olive oil', 'eggs']);
  letGo(drag('flour', 101), 101);
  assert.deepEqual(items(), ['sugar', 'flour', 'olive oil', 'eggs']);
});

test('a row can be dragged to both ends, also by letting go far outside the list', () => {
  editForm(...ALL);
  letGo(drag('flour', 5000), 5000);
  assert.deepEqual(items(), ['sugar', 'olive oil', 'eggs', 'flour']);
  assert.equal(announced(), 'Flour moved to position 4 of 4');
  letGo(drag('eggs', -5000), -5000);
  assert.deepEqual(items(), ['eggs', 'sugar', 'olive oil', 'flour']);
  assert.equal(announced(), 'Eggs moved to position 1 of 4');
});

test('a row dropped where it was changes and announces nothing', () => {
  const { closed } = editForm(...ALL);
  const held = drag('sugar', 185);
  fireEvent.pointerMove(held, pointer(105));
  letGo(held, 105);
  assert.deepEqual(items(), ['flour', 'sugar', 'olive oil', 'eggs']);
  assert.equal(announced(), '');
  assertDragIsOver();
  fireEvent.click(button('Cancel'));
  assert.deepEqual(closed, ['cancel'], 'nothing to ask about');
});

const ENDINGS = {
  Escape: (held) => fireEvent.keyDown(held, { key: 'Escape' }),
  'a cancelled pointer': (held) => fireEvent.pointerCancel(held, pointer(185, { buttons: 0 })),
  'a lost capture': (held) => fireEvent.lostPointerCapture(held, pointer(185)),
  'a button let go unseen': (held) => fireEvent.pointerMove(held, pointer(185, { buttons: 0 })),
};
for (const [name, end] of Object.entries(ENDINGS)) {
  test(`${name} ends the drag with the list as it was`, () => {
    editForm(...ALL);
    const held = drag('flour', 185);
    end(held);
    assertDragIsOver();
    letGo(held, 185);
    assert.deepEqual(items(), ['flour', 'sugar', 'olive oil', 'eggs']);
    assert.equal(announced(), '');
  });
}

test('closing the form during a drag leaves no listener and no frame', () => {
  const { unmount } = editForm(...ALL);
  drag('flour', 185);
  assert.ok(listening.size > 0 && frames.size > 0);
  unmount();
  assert.equal(frames.size, 0);
  assert.deepEqual([...listening], []);
});

test('removing the dragged row ends the drag', () => {
  editForm(...ALL);
  drag('flour', 185);
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove ingredient' })[0]);
  nextFrame();
  assert.deepEqual(items(), ['sugar', 'olive oil', 'eggs']);
  assertDragIsOver();
});

test('Escape during a drag does not close the form; the next one does', () => {
  const { closed } = editForm(...ALL);
  const held = drag('flour', 185);
  fireEvent.keyDown(held, { key: 'Escape' });
  assert.deepEqual(closed, []);
  fireEvent.keyDown(held, { key: 'Escape' });
  assert.deepEqual(closed, ['cancel']);
});

test('a second finger neither takes another row nor moves or drops the first', () => {
  editForm(...ALL);
  const held = drag('flour', 185);
  const second = { pointerId: 2, isPrimary: false };
  fireEvent.pointerDown(grip('eggs'), pointer(230, second));
  fireEvent.pointerMove(grip('eggs'), pointer(5, second));
  nextFrame();
  assert.equal(shifts()[0], 'translateY(165px)');
  fireEvent.pointerUp(grip('eggs'), pointer(5, { ...second, buttons: 0 }));
  fireEvent.pointerCancel(grip('eggs'), pointer(5, second));
  // A mouse beside the finger is the first pointer of its own kind.
  fireEvent.pointerDown(grip('eggs'), pointer(230, { pointerId: 3 }));
  letGo(held, 185);
  assert.deepEqual(items(), ['sugar', 'olive oil', 'flour', 'eggs']);
});

test('the right mouse button and a second finger alone do not drag', () => {
  editForm(...ALL);
  for (const other of [{ button: 2, buttons: 3 }, { isPrimary: false }]) {
    fireEvent.pointerDown(grip('flour'), pointer(20, other));
    fireEvent.pointerMove(grip('flour'), pointer(185, { ...other, button: -1 }));
    letGo(grip('flour'), 185);
    assert.deepEqual(items(), ['flour', 'sugar', 'olive oil', 'eggs']);
  }
});

const arrowRows = () => rows().filter((row) => row.hasAttribute('data-arrows')).map((row) => row.querySelector('input[name="ingredientItem"]').value);
/** A press as the browser reports it: a click with a detail follows the pointer. */
function tap(item, wobble = 0) {
  fireEvent.pointerDown(grip(item), pointer(20));
  fireEvent.pointerMove(grip(item), pointer(20 + wobble));
  letGo(grip(item), 20 + wobble);
  fireEvent.click(grip(item), { detail: 1 });
}

test('a tap on a grip shows the arrows of that row only, and another tap hides them', () => {
  editForm(...ALL);
  assert.deepEqual(arrowRows(), []);
  tap('flour', 3);
  assert.deepEqual(arrowRows(), ['flour']);
  assert.equal(grip('flour').getAttribute('aria-expanded'), 'true');
  tap('eggs');
  assert.deepEqual(arrowRows(), ['eggs']);
  assert.equal(grip('flour').getAttribute('aria-expanded'), 'false');
  tap('eggs');
  assert.deepEqual(arrowRows(), []);
  assert.deepEqual(items(), ['flour', 'sugar', 'olive oil', 'eggs']);
});

test('the click that ends a drag is not a tap, but the Enter key and the next tap are', () => {
  editForm(...ALL);
  letGo(drag('flour', 185), 185);
  fireEvent.click(grip('flour'), { detail: 1 });
  assert.deepEqual(arrowRows(), []);
  fireEvent.click(grip('flour'), { detail: 0 });
  assert.deepEqual(arrowRows(), ['flour']);
  tap('eggs');
  assert.deepEqual(arrowRows(), ['eggs']);
});

test('of two rows with the same ingredient and stored id, the one dragged is moved', () => {
  editForm({ ...FLOUR, amount: 'first' }, { ...FLOUR, amount: 'second' }, OIL);
  letGo(drag('flour (ingredient 1)', 5000), 5000);
  const amounts = [...document.querySelectorAll('input[name="ingredientAmount"]')].map((input) => input.value);
  assert.deepEqual(amounts, ['second', '3', 'first']);
  assert.equal(announced(), 'Flour (ingredient 1) moved to position 3 of 3');
  assert.equal(focusedName(), 'Reorder flour (ingredient 3)');
});

test('a held Enter key does not keep showing and hiding the arrows', () => {
  editForm(...ALL);
  assert.equal(fireEvent.keyDown(grip('flour'), { key: 'Enter', repeat: true }), false);
  assert.equal(fireEvent.keyDown(grip('flour'), { key: 'Enter' }), true, 'a single press is left alone');
});

test('the form says how to reorder', () => {
  editForm(FLOUR, OIL);
  assert.ok(screen.getByText('Drag the dots to reorder, or press them for arrows.'));
});

test('the only row cannot be reordered: its grip is disabled and the form does not explain it', () => {
  editForm(FLOUR);
  assert.ok(grip('flour').disabled);
  assert.equal(screen.queryByText(/Drag the dots/), null);
});

test('the form scrolls near its edges, faster closer to them, until the end of the list is in view', () => {
  const area = (top, bottom) => ({ getBoundingClientRect: () => new DOMRect(0, top, 300, bottom - top) });
  const scrolledBy = (pointerY, list = area(-500, 1500)) => {
    const form = { ...area(100, 700), scrollTop: 400 };
    scrollNearEdge(form, list, pointerY, 16);
    return form.scrollTop - 400;
  };
  assert.equal(scrolledBy(400), 0);
  assert.ok(scrolledBy(660) > 0);
  assert.ok(scrolledBy(699) > scrolledBy(660));
  assert.ok(scrolledBy(140) < 0);
  assert.ok(scrolledBy(101) < scrolledBy(140));
  assert.equal(scrolledBy(699, area(-500, 700)), 0, 'the last row is in view');
  assert.equal(scrolledBy(101, area(100, 1500)), 0, 'the first row is in view');
});

test('rows slide aside only for people who have not asked for less motion', () => {
  const moving = readRules('ingredientDrag.css').filter(({ style }) => style.transition || style.animation);
  assert.deepEqual(moving.map(({ within }) => within), ['@media (prefers-reduced-motion: no-preference)']);
});
