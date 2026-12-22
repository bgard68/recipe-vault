// The ingredient row that was just moved is marked, for the stylesheet to highlight briefly. The
// mark differs from one move to the next, so that a second move of the same row starts it again.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h, useState } from 'react';
import { IngredientEditor } from '../src/components/IngredientEditor.tsx';

afterEach(cleanup);

function Harness() {
  const [ingredients, setIngredients] = useState(
    ['flour', 'sugar', 'oil'].map((item) => ({ id: item, rowKey: item, amount: '', unit: '', item }))
  );
  return h(IngredientEditor, { ingredients, setIngredients });
}
const marks = () =>
  [...document.querySelectorAll('.ingredient-edit-row')].map((row) => [
    row.querySelector('input[name="ingredientItem"]').value,
    row.getAttribute('data-moved'),
  ]);
const move = (name) => fireEvent.click(screen.getByRole('button', { name }));

test('each of the two marks has an animation of its own in the stylesheet', () => {
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  document.head.append(style);
  try {
    render(h(Harness));
    const animationOfMovedRow = () => {
      const { animation, animationName } = window.getComputedStyle(document.querySelector('[data-moved]'));
      // happy-dom does not split the shorthand, whose first word is the name in styles.css.
      return animationName || animation.split(' ')[0];
    };
    move('Move oil up');
    const odd = animationOfMovedRow();
    move('Move oil up');
    const even = animationOfMovedRow();
    assert.notEqual(odd, even);
    const defined = [...style.sheet.cssRules].filter((rule) => rule instanceof CSSKeyframesRule).map((rule) => rule.name);
    for (const name of [odd, even]) assert.ok(defined.includes(name), `no @keyframes named "${name}"`);
  } finally {
    style.remove();
  }
});

test('only the row moved last is marked, and moving it again changes the mark', () => {
  render(h(Harness));
  assert.deepEqual(marks(), [['flour', null], ['sugar', null], ['oil', null]]);
  move('Move oil up');
  assert.deepEqual(marks(), [['flour', null], ['oil', 'odd'], ['sugar', null]]);
  move('Move oil up');
  assert.deepEqual(marks(), [['oil', 'even'], ['flour', null], ['sugar', null]]);
  move('Move sugar up');
  assert.deepEqual(marks(), [['oil', null], ['sugar', 'odd'], ['flour', null]]);
});
