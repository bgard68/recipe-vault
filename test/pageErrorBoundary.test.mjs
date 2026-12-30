// A page that throws while rendering: a message and a Reload button instead of a blank page. Opened
// through src/main.tsx, with a shared page that throws for one link, so the wiring is tested too.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';

const BROKEN = 'B'.repeat(43);
const GOOD = 'G'.repeat(43);
const BUG = 'the page has a bug';
const THROWING_PAGE = `
  export function SharedRecipePage({ token }) {
    if (token === '${BROKEN}') throw new Error('${BUG}');
    return 'The shared recipe';
  }`;

registerHooks({
  load: (url, context, nextLoad) => {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (url.endsWith('/SharedRecipePage.tsx')) return { format: 'module', source: THROWING_PAGE, shortCircuit: true };
    return nextLoad(url, context);
  },
});

const MESSAGE = 'Something went wrong and this page could not be shown. Reload it to carry on.';
const realError = console.error;
const realReload = window.location.reload;
const realAdd = window.addEventListener;
let logged;
let hashListeners;
let reloads;

beforeEach(() => {
  logged = [];
  reloads = 0;
  console.error = (...args) => logged.push(args);
  window.location.reload = () => (reloads += 1);
  // Unlike a browser, happy-dom sends a hashchange after replaceState, so the test sends its own.
  hashListeners = [];
  window.addEventListener = function (type, listener, ...rest) {
    if (type === 'hashchange') hashListeners.push(listener);
    else realAdd.call(this, type, listener, ...rest);
  };
});
afterEach(() => {
  cleanup();
  document.getElementById('root')?.remove();
  console.error = realError;
  window.location.reload = realReload;
  window.addEventListener = realAdd;
});

/** What reportError wrote; React logs a caught error as well. */
const reported = () => logged.filter(([first]) => first === '[recipe-vault] Show the page:').map(([, err]) => err.message);

function assertFailedPage() {
  assert.match(screen.getByRole('alert').textContent, new RegExp(MESSAGE));
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  assert.equal(reloads, 1);
  assert.deepEqual(reported(), [BUG]);
}

test('a page that throws gives the message and a Reload button, and another link still opens', async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  window.history.replaceState(null, '', `/#share=${BROKEN}`);
  await act(async () => {
    await import('../src/main.tsx');
  });
  assertFailedPage();

  window.history.replaceState(null, '', `/#share=${GOOD}`);
  await act(async () => hashListeners.forEach((listener) => listener(new Event('hashchange'))));
  assert.equal(root.textContent, 'The shared recipe');
});

test('a page that breaks later gives the same, and a new page that throws too is tried once', async () => {
  const { PageErrorBoundary } = await import('../src/components/PageErrorBoundary.tsx');
  const Child = ({ broken }) => {
    if (broken) throw new Error(BUG);
    return 'Fine';
  };
  const page = (broken) => h(PageErrorBoundary, null, h(Child, { broken }));
  const { container, rerender } = render(page(false));
  assert.equal(container.textContent, 'Fine');
  rerender(page(true));
  assertFailedPage();

  rerender(page(true));
  assert.ok(screen.getByRole('button', { name: 'Reload' }));
  assert.deepEqual(reported(), [BUG, BUG]);
});
