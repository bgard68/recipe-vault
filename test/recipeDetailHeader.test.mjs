// The recipe window's header, its "More" menu and the action row under the times. Which header
// buttons show at which width is CSS (.wide-only, .narrow-only): only the test of that loads it.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { RecipeDetailHeader } from '../src/components/RecipeDetailHeader.tsx';
import { RecipeDetailIntro } from '../src/components/RecipeDetailIntro.tsx';

const realPrint = window.print;
const realWidth = window.innerWidth;
afterEach(() => {
  cleanup();
  window.print = realPrint;
  window.happyDOM.setViewport({ width: realWidth });
});

const RECIPE = {
  id: 'r1',
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 0,
  favorite: false,
  tags: [],
};

function renderHeader(props = {}) {
  const calls = [];
  const record = (name) => (recipe) => calls.push([name, recipe?.id]);
  window.print = () => calls.push(['print']);
  render(
    h(RecipeDetailHeader, {
      recipe: RECIPE,
      onClose: () => calls.push(['close']),
      onEdit: record('edit'),
      onDuplicate: record('duplicate'),
      onToggleFavorite: record('favorite'),
      onShare: record('share'),
      ...props,
    })
  );
  return calls;
}
const more = () => screen.getByRole('button', { name: 'More actions' });
const isOpen = () => more().getAttribute('aria-expanded') === 'true' && screen.queryByRole('menu') !== null;
const isClosed = () => more().getAttribute('aria-expanded') === 'false' && screen.queryByRole('menu') === null;
const items = () => screen.getAllByRole('menuitem').map((item) => item.textContent);
const item = (name) => screen.getByRole('menuitem', { name });
// Names only: a failing assert.equal on DOM nodes makes node:assert walk the whole DOM.
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;
const press = (key) => fireEvent.keyDown(document.activeElement, { key });

test('the wide header has every action as a button, and the More menu is only for phones', () => {
  renderHeader();
  const wide = [...document.querySelectorAll('.modal-actions .wide-only')].map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(wide, ['Share recipe', 'Duplicate recipe', 'Print recipe', 'Edit recipe']);
  assert.ok(more().closest('.narrow-only'));
  assert.equal(more().getAttribute('aria-haspopup'), 'menu');
  assert.ok(isClosed());
});

test('up to 720 px the stylesheet shows the More menu, wider the separate buttons, never both', () => {
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  document.head.append(style);
  try {
    const shownAt = (width) => {
      // Rendered again each time: happy-dom keeps an element's computed style over a resize.
      cleanup();
      window.happyDOM.setViewport({ width });
      renderHeader();
      const shown = (selector) =>
        [...document.querySelectorAll(selector)].map((el) => window.getComputedStyle(el).display !== 'none');
      return { separate: shown('.modal-actions .wide-only'), more: shown('.modal-actions .narrow-only') };
    };
    assert.deepEqual(shownAt(720), { separate: [false, false, false, false], more: [true] });
    assert.deepEqual(shownAt(721), { separate: [true, true, true, true], more: [false] });
  } finally {
    style.remove();
  }
});

test('widening the window past 720 px closes the menu, which is not shown there', () => {
  window.happyDOM.setViewport({ width: 720 });
  renderHeader();
  fireEvent.click(more());
  act(() => window.happyDOM.setViewport({ width: 600 }));
  assert.ok(isOpen());
  act(() => window.happyDOM.setViewport({ width: 721 }));
  assert.ok(isClosed());
});

test('the menu opens on its first item and closes on the button again', () => {
  renderHeader();
  fireEvent.click(more());
  assert.ok(isOpen());
  assert.deepEqual(items(), ['Share recipe', 'Duplicate recipe', 'Print recipe', 'Edit recipe']);
  assert.equal(focused(), 'Share recipe');
  fireEvent.click(more());
  assert.ok(isClosed());
});

test('a double click on Duplicate makes one copy; a press a second later makes another', () => {
  const realNow = performance.now;
  let now = 5000;
  performance.now = () => now;
  try {
    const calls = renderHeader();
    const duplicate = screen.getByRole('button', { name: 'Duplicate recipe' });
    fireEvent.click(duplicate);
    now += 999;
    fireEvent.click(duplicate);
    assert.deepEqual(calls, [['duplicate', 'r1']]);
    now += 1;
    fireEvent.click(duplicate);
    assert.deepEqual(calls, [['duplicate', 'r1'], ['duplicate', 'r1']]);
  } finally {
    performance.now = realNow;
  }
});

// A browser clicks a focused button for each Enter keydown that is not prevented, repeats of a held
// key included. The DOM here does not, so these tests show which keydowns are prevented, and not
// that a held key makes one copy.
const enterPrevented = (element, repeat) => {
  const event = createEvent.keyDown(element, { key: 'Enter', repeat });
  fireEvent(element, event);
  return event.defaultPrevented;
};

test('on Duplicate a repeat of a held Enter is prevented, and a new press is not', () => {
  renderHeader();
  const duplicate = screen.getByRole('button', { name: 'Duplicate recipe' });
  assert.deepEqual([false, true, true, false].map((repeat) => enterPrevented(duplicate, repeat)), [false, true, true, false]);
});

test('a repeat of a held Enter is prevented on More and on the menu items, and a new press is not', () => {
  renderHeader();
  assert.equal(enterPrevented(more(), false), false);
  assert.equal(enterPrevented(more(), true), true, 'closed: it would open the menu again');
  fireEvent.click(more());
  for (const name of items()) {
    assert.equal(enterPrevented(item(name), false), false, name);
    assert.equal(enterPrevented(item(name), true), true, name);
  }
  assert.ok(isOpen());
});

test('without onShare there is no Share anywhere', () => {
  renderHeader({ onShare: undefined });
  fireEvent.click(more());
  assert.deepEqual(items(), ['Duplicate recipe', 'Print recipe', 'Edit recipe']);
  assert.equal(screen.queryByRole('button', { name: 'Share recipe' }) === null, true);
});

test('choosing an item closes the menu and has focus on More before the action runs', () => {
  let focusedWhenShared;
  const calls = renderHeader({ onShare: () => (focusedWhenShared = focused()) });
  fireEvent.click(more());
  fireEvent.click(item('Share recipe'));
  assert.equal(focusedWhenShared, 'More actions');
  assert.ok(isClosed());
  for (const name of ['Print recipe', 'Duplicate recipe', 'Edit recipe']) {
    fireEvent.click(more());
    fireEvent.click(item(name));
  }
  assert.deepEqual(calls, [['print'], ['duplicate', 'r1'], ['edit', 'r1']]);
});

test('Up and Down go round, past an Edit that must wait, and Home and End go to the ends', () => {
  renderHeader({ editDisabled: true });
  fireEvent.click(more());
  assert.equal(item('Edit recipe').disabled, true);
  const after = (key) => {
    press(key);
    return focused();
  };
  assert.deepEqual(['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End'].map(after), [
    'Duplicate recipe',
    'Print recipe',
    'Share recipe',
    'Print recipe',
    'Share recipe',
    'Print recipe',
  ]);
});

test('Escape closes only the menu: the window hears the next one', () => {
  const heard = [];
  const listen = (e) => heard.push(e.key);
  window.addEventListener('keydown', listen);
  try {
    renderHeader();
    fireEvent.click(more());
    press('Escape');
    assert.ok(isClosed());
    assert.equal(focused(), 'More actions');
    assert.deepEqual(heard, []);
    press('Escape');
    assert.deepEqual(heard, ['Escape']);
  } finally {
    window.removeEventListener('keydown', listen);
  }
});

test('a click on the menu beside its items keeps focus in it, so Escape still closes only the menu', () => {
  const heard = [];
  const listen = (e) => heard.push(e.key);
  window.addEventListener('keydown', listen);
  try {
    renderHeader({ editDisabled: true });
    fireEvent.click(more());
    // A browser gives focus to the nearest focusable element around the click. Without a tabindex
    // of its own that is not the menu but the recipe window's panel, outside it.
    const menu = screen.getByRole('menu');
    assert.equal(menu.getAttribute('tabindex'), '-1');
    menu.focus();
    press('Escape');
    assert.ok(isClosed());
    assert.equal(focused(), 'More actions');
    assert.deepEqual(heard, []);
  } finally {
    window.removeEventListener('keydown', listen);
  }
});

test('Tab closes the menu and goes on from the More button', () => {
  renderHeader();
  fireEvent.click(more());
  const tab = createEvent.keyDown(document.activeElement, { key: 'Tab' });
  fireEvent(document.activeElement, tab);
  assert.ok(isClosed());
  assert.equal(focused(), 'More actions');
  assert.equal(tab.defaultPrevented, false, 'the browser still moves focus on');
});

test('a press outside closes the menu, one inside does not', () => {
  renderHeader();
  fireEvent.click(more());
  fireEvent.pointerDown(item('Print recipe'));
  assert.ok(isOpen());
  fireEvent.pointerDown(document.body);
  assert.ok(isClosed());
});

function renderIntro(props) {
  render(h(RecipeDetailIntro, { recipe: RECIPE, servings: 2, setServings: () => {}, onRate: () => {}, ...props }));
}
const actionRow = () => [...document.querySelectorAll('.detail-actions button')].map((b) => b.textContent.trim());

test('the action row shows only the actions it is given', () => {
  const calls = [];
  const onAddToShoppingList = () => calls.push('list');
  const onPlan = () => calls.push('plan');
  renderIntro({ onAddToShoppingList, onPlan });
  assert.deepEqual(actionRow(), ['Add to shopping list', 'Plan this recipe']);
  for (const button of document.querySelectorAll('.detail-actions button')) fireEvent.click(button);
  assert.deepEqual(calls, ['list', 'plan']);
  cleanup();
  renderIntro({ onPlan });
  assert.deepEqual(actionRow(), ['Plan this recipe']);
  cleanup();
  renderIntro({});
  assert.equal(document.querySelector('.detail-actions') === null, true);
});

test('Add to shopping list can be disabled on its own', () => {
  renderIntro({ onAddToShoppingList: () => {}, onPlan: () => {}, addToListDisabled: true });
  assert.deepEqual([...document.querySelectorAll('.detail-actions button')].map((b) => b.disabled), [true, false]);
});
