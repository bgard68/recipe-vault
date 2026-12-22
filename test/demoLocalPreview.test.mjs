// Without Entra settings (local development) the demo does not exist: the link changes nothing, and
// local preview still asks the API which storage it uses.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { App } from '../src/App.tsx';
import { getCurrentSession } from '../src/api/authSessionStore.ts';

const realFetch = globalThis.fetch;
let urls;

beforeEach(() => {
  urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    const body = String(url).endsWith('/api/health') ? { storage: 'local-file' } : { recipes: [], storage: 'local-file' };
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  };
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

test('local preview ignores the demo link and keeps its own user, storage and header', async () => {
  window.history.replaceState(null, '', '/?demo');
  render(h(App));
  const open = await screen.findByRole('button', { name: 'Open Local Kitchen Preview' });
  assert.equal(screen.queryByRole('button', { name: 'Try the demo' }), null);
  assert.equal(urls.filter((url) => url.endsWith('/api/health')).length, 1);
  fireEvent.click(open);
  await screen.findByText('Local API');
  assert.equal(screen.queryByText(/Demo: saved only/), null);
  assert.equal(getCurrentSession().userId, 'local-dev-user');
  assert.ok(screen.getByRole('button', { name: 'Sign out' }));
});
