// The page behind a share link when the API's daily limit is used up: a 429 with a long wait, every
// kind of Retry-After an outside server could send, and a recipe that is cut off part-way.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { readSharedRecipe } from '../src/api/shareApi.ts';
import { SharedRecipePage } from '../src/components/SharedRecipePage.tsx';

const TOKEN = 'a-B_'.repeat(10) + 'xyz';
const TODAY =
  'Shared recipes have reached their daily limit. This link may still work. Please try again later: the limit resets within 24 hours.';
const MINUTE = 'There are too many requests right now. Wait a minute, then try again.';
const FAILED = 'We could not load this recipe. The link may still work. Check your connection and try again.';
const JSON_TYPE = { 'Content-Type': 'application/json' };

const realFetch = globalThis.fetch;
const realError = console.error;
let sent;
let answer;

beforeEach(() => {
  sent = 0;
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = async () => {
    sent += 1;
    return answer();
  };
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  console.error = realError;
});

const refused = (retryAfter) => () =>
  new Response(JSON.stringify({ error: 'x' }), {
    status: 429,
    headers: retryAfter === null ? JSON_TYPE : { ...JSON_TYPE, 'Retry-After': retryAfter },
  });
const inTheFuture = (ms) => new Date(Date.now() + ms).toUTCString();

for (const [what, retryAfter, words] of [
  ['61 seconds', '61', TODAY],
  ['most of a day', '80000', TODAY],
  ['a huge number', '9'.repeat(400), TODAY],
  ['a date hours away', inTheFuture(5 * 3_600_000), TODAY],
  ['60 seconds', '60', MINUTE],
  ['no header', null, MINUTE],
  ['a negative number', '-36000', MINUTE],
  ['a fraction', '36000.5', MINUTE],
  ['a date in the past', inTheFuture(-3_600_000), MINUTE],
  ['garbage', '<b>tomorrow</b>', MINUTE],
]) {
  test(`a 429 with ${what} says ${words === TODAY ? 'that the daily limit is reached' : 'to wait a minute'}`, async () => {
    answer = refused(retryAfter);
    render(h(SharedRecipePage, { token: TOKEN }));
    assert.equal((await screen.findByRole('alert')).textContent, words);
    assert.equal(screen.queryByRole('button', { name: 'Try again' }) !== null, words === MINUTE);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    assert.equal(sent, 1, 'not asked for again by itself');
  });
}

const WHOLE = JSON.stringify({
  recipe: { title: 'Soup', servings: 2, ingredients: [{ item: 'stock' }], steps: ['Boil', 'Eat'] },
  reportEmail: 'reports@example.test',
});
const ok = (body) => new Response(body, { status: 200, headers: JSON_TYPE });
/** A browser rejects the body read with a TypeError; happy-dom has an error of its own for it. */
const broken = () => Object.assign(ok(WHOLE), { text: () => Promise.reject(new TypeError('network error')) });

for (const [how, cutOff] of [
  ['whose connection fails part-way', broken],
  ['whose JSON ends early', () => ok(WHOLE.slice(0, -40))],
  ['with nothing in it', () => ok('')],
]) {
  test(`a recipe ${how} shows a plain message and nothing of the recipe, after one request`, async () => {
    answer = cutOff;
    render(h(SharedRecipePage, { token: TOKEN }));
    assert.equal((await screen.findByRole('alert')).textContent, FAILED);
    assert.equal(document.body.textContent.includes('Soup'), false);
    assert.equal(screen.getAllByRole('button', { name: 'Try again' }).length, 1);
    assert.equal(sent, 1);
  });
}

test('a recipe that is cut off is not asked for again during the 90 seconds a start-up may take', async () => {
  answer = broken;
  let waits = 0;
  const sleep = async () => {
    waits += 1;
    if (waits > 3) throw new Error('it keeps asking');
  };
  const result = await readSharedRecipe(TOKEN, { signal: new AbortController().signal, sleep });
  assert.deepEqual([result, sent, waits], [{ kind: 'failed' }, 1, 0]);
});
