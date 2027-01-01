// useDialogFocus in a DOM: focus moves in, Tab is trapped, focus returns on close, and only the
// top dialog traps when one opens over another.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement as h, useLayoutEffect, useRef } from 'react';
import { useDialogFocus } from '../src/hooks/useDialogFocus.ts';

// happy-dom does no layout, so every element reports no client rects and would count as
// hidden; the hook only offers visible controls to Tab. Report one rect for connected elements.
const originalRects = HTMLElement.prototype.getClientRects;
beforeEach(() => {
  HTMLElement.prototype.getClientRects = function () {
    return this.isConnected ? [{ width: 1, height: 1 }] : [];
  };
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.getClientRects = originalRects;
  document.body.innerHTML = '';
});

function Dialog({ name }) {
  const ref = useRef(null);
  useDialogFocus(ref);
  return h(
    'div',
    { ref, tabIndex: -1, 'data-testid': name },
    h('button', { type: 'button' }, `${name} first`),
    h('button', { type: 'button' }, `${name} last`)
  );
}

const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey });
const byText = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent === text);

function withOpener() {
  const opener = document.createElement('button');
  opener.textContent = 'opener';
  document.body.appendChild(opener);
  opener.focus();
  return opener;
}

test('focus moves into the panel on open and returns to the opener on close', () => {
  const opener = withOpener();
  const { unmount, getByTestId } = render(h(Dialog, { name: 'a' }));
  assert.equal(document.activeElement, getByTestId('a'));
  unmount();
  assert.equal(document.activeElement, opener);
});

test('a dialog that nothing focused had opened leaves the focus where the user has put it by the time it closes', () => {
  const next = withOpener();
  next.blur();
  // The effects' cleanup runs after the dialog has gone from the page; a layout effect is between the two.
  function Page({ open }) {
    useLayoutEffect(() => {
      if (!open) next.focus();
    }, [open]);
    return open ? h(Dialog, { name: 'a' }) : null;
  }
  assert.ok(document.activeElement === document.body);
  const { rerender, getByTestId } = render(h(Page, { open: true }));
  assert.ok(document.activeElement === getByTestId('a'));
  rerender(h(Page, { open: false }));
  assert.ok(document.activeElement === next, `the focus is on ${document.activeElement.localName}`);
});

test('Tab from the last control wraps to the first, Shift+Tab from the first to the last', () => {
  withOpener();
  render(h(Dialog, { name: 'a' }));
  byText('a last').focus();
  tab();
  assert.equal(document.activeElement, byText('a first'));
  tab(true);
  assert.equal(document.activeElement, byText('a last'));
});

test('Tab from outside the panel is pulled back in', () => {
  const opener = withOpener();
  render(h(Dialog, { name: 'a' }));
  opener.focus();
  tab();
  assert.equal(document.activeElement, byText('a first'));
});

test('with a dialog over another, only the top one traps Tab', () => {
  withOpener();
  const { rerender } = render(h('div', null, h(Dialog, { name: 'under', key: 'u' })));
  rerender(h('div', null, h(Dialog, { name: 'under', key: 'u' }), h(Dialog, { name: 'over', key: 'o' })));
  // Tab between two controls of the top dialog must be left to the browser. Without the stack,
  // the lower dialog's trap saw focus "outside" its panel and cancelled the Tab, so focus stuck.
  byText('over first').focus();
  assert.equal(tab(), true, 'Tab inside the top dialog is not cancelled');
  assert.equal(document.activeElement, byText('over first'), 'and no trap moved focus');
  byText('over last').focus();
  tab();
  assert.equal(document.activeElement, byText('over first'), 'the top dialog wraps focus to its own first control');
  // Closing the top one hands trapping back to the one underneath.
  rerender(h('div', null, h(Dialog, { name: 'under', key: 'u' })));
  byText('under last').focus();
  tab();
  assert.equal(document.activeElement, byText('under first'));
});
