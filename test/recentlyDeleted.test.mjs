// The "Recently deleted" window over a scripted API: every state by its words, where the focus goes after
// each action, and that nothing is deleted or put back by accident, twice, or for the next person.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement as h, StrictMode, useState } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { RestoreRefusedError } from '../src/api/deletedRecipesApi.ts';
import { replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';
import { RecentlyDeletedDialog } from '../src/components/RecentlyDeletedDialog.tsx';
import { deleteNote, whenDeletedText } from '../src/utils/deletedMessages.ts';
import { startBackSteps } from '../src/utils/backSteps.ts';
import { ApiError, RequestTimeoutError } from '../src/utils/errors.ts';

const TOP_LINE = 'Recipes you delete stay here for 30 days. When the list is full, the oldest go first.';
const FULL_LINE = 'This list is full. The next recipe you delete removes the oldest one here.';
const EMPTY = 'Nothing deleted in the last 30 days.';
const OFFLINE = 'The recipe service could not be reached. Check your connection.';
const UNCLEAR = 'We do not know if it worked. Try again: it cannot be put back twice.';
const LIST = 'GET /api/deleted-recipes';
const EMPTY_ALL = 'DELETE /api/deleted-recipes';

const idOf = (n) => `deleted-${n.toString(16).padStart(64, '0')}`;
const entry = (n, title, extra = {}) => ({
  deletedId: idOf(n),
  recipeId: `recipe-${n}`,
  title,
  deletedAt: new Date().toISOString(),
  daysLeft: 30,
  ...extra,
});
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const gone = () => new Response(null, { status: 204 });

/** A promise to settle from outside. */
function later() {
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
}

const realConsoleError = console.error;
let stored;
let full;
let requests;
/** Set to hold or replace an answer: (line) => Response | Promise | undefined. */
let intercept;
/** What the app's own restore does, and what it was asked for. */
let restore;
let restored;
let refreshes;
let closed;
let putBackDependencies;
let stopBackSteps;

async function api(url, init = {}) {
  const line = `${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`;
  requests.push(line);
  const special = await intercept(line);
  if (special) return special;
  if (line === LIST) return json(200, { recipes: stored, full });
  if (line === EMPTY_ALL) stored = [];
  else stored = stored.filter(({ deletedId }) => !line.endsWith(deletedId));
  return gone();
}

beforeEach(() => {
  stored = [entry(1, 'Chili'), entry(2, 'Lemon Cake'), entry(3, 'Pot Roast')];
  full = false;
  requests = [];
  intercept = () => undefined;
  restored = [];
  restore = async () => ({ recipe: {}, etag: null, newId: false });
  refreshes = 0;
  closed = 0;
  console.error = () => undefined; // The failures scripted here are logged by design.
  stopBackSteps = startBackSteps();
  setCurrentSession({ isAuthenticated: true, userId: 'one', provider: 'entra-external-id' });
  putBackDependencies = replaceApiDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch: api, sleep: async () => undefined, random: () => 0 },
  });
});
afterEach(() => {
  cleanup();
  putBackDependencies();
  stopBackSteps();
  console.error = realConsoleError;
  setCurrentSession(null);
  window.history.replaceState(null, '', '/');
});

/** The app around the window: the button that opens it, and what it is given. */
function Page() {
  const [open, setOpen] = useState(false);
  return h(
    'div',
    null,
    h('button', { type: 'button', onClick: () => setOpen(true) }, 'Open it'),
    open &&
      h(RecentlyDeletedDialog, {
        restore: (one) => {
          restored.push(one.deletedId);
          return restore(one);
        },
        refreshRecipes: () => (refreshes += 1),
        onClose: () => {
          closed += 1;
          setOpen(false);
        },
      })
  );
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
async function open() {
  render(h(StrictMode, null, h(Page)));
  const opener = screen.getByRole('button', { name: 'Open it' });
  opener.focus();
  fireEvent.click(opener);
  await settle();
  return opener;
}
const dialog = () => screen.queryByRole('dialog', { name: 'Recently deleted' });
const panel = () => document.querySelector('.modal-panel');
const button = (name) => within(dialog()).getByRole('button', { name });
const noButton = (name) => within(dialog()).queryByRole('button', { name }) === null;
const titles = () => [...document.querySelectorAll('.rd-row h3')].map((heading) => heading.textContent);
const status = () => within(dialog()).getByRole('status').textContent;
const alertText = () => within(dialog()).queryByRole('alert')?.textContent ?? null;
const shows = (text) => dialog().textContent.includes(text);
/** As a person presses it: a real click gives a button the focus and counts itself. */
async function press(name, detail = 1) {
  const pressed = button(name);
  pressed.focus();
  fireEvent.click(pressed, { detail });
  await settle();
}
const escape = async () => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await settle();
};
const back = async () => {
  await act(async () => window.history.go(-1));
  await settle();
};
/** Not assert.equal: to describe two elements that differ it would print the whole page, for minutes. */
function assertFocusOn(element, message = '') {
  const active = document.activeElement;
  assert.ok(active === element, `${message} focus is on ${active?.outerHTML.slice(0, 120)}`);
}
const removals = () => requests.filter((line) => line.startsWith('DELETE'));

test('it says that it loads, and does not call the list empty before it has been read', async () => {
  const answer = later();
  intercept = () => answer.promise;
  await open();
  assert.equal(status(), 'Loading…');
  assert.ok(shows(TOP_LINE));
  assert.ok(!shows(EMPTY));
  const line = within(dialog()).getByRole('status');
  answer.resolve(json(200, { recipes: [], full: false }));
  await settle();
  assert.equal(within(dialog()).getByRole('status'), line, 'the same line, or its next text may not be read out');
  assert.equal(status(), '');
  assert.ok(shows(EMPTY));
  assert.ok(!shows(TOP_LINE));
});

test('the list has each title, when it was deleted and how long it stays, newest first', async () => {
  const daysAgo = (days) => {
    const date = new Date();
    date.setDate(date.getDate() - days);
    return date.toISOString();
  };
  stored = [entry(1, 'Chili'), entry(2, 'Lemon Cake', { deletedAt: daysAgo(1), daysLeft: 29 })];
  await open();
  assert.deepEqual(titles(), ['Chili', 'Lemon Cake']);
  assert.ok(shows(TOP_LINE));
  assert.ok(shows('Deleted today · 30 days left'));
  assert.ok(shows('Deleted yesterday · 29 days left'));
  assert.ok(!shows(FULL_LINE));
  assert.equal(button('Delete Chili forever').title, 'Delete forever');
  assert.ok(button('Delete all forever'));
});

test('the day is that of the user, and the days left are those of the API', () => {
  const now = new Date(2026, 11, 31, 0, 30);
  const text = (deletedAt, daysLeft) => whenDeletedText({ deletedAt: deletedAt.toISOString(), daysLeft }, now, 'en-US');
  assert.equal(text(new Date(2026, 11, 31, 0, 1), 30), 'Deleted today · 30 days left');
  assert.equal(text(new Date(2026, 11, 30, 23, 59), 30), 'Deleted yesterday · 30 days left');
  assert.equal(text(new Date(2026, 11, 12, 12), 11), 'Deleted December 12 · 11 days left');
  assert.equal(text(new Date(2026, 11, 2, 12), 2), 'Deleted December 2 · 2 days left');
  assert.equal(text(new Date(2026, 11, 2, 12), 1), 'Deleted December 2 · last day');
});

test('the line under the question before a delete says what can be done afterwards', () => {
  assert.equal(deleteNote(false), 'You can put it back for 30 days. Links you shared to it stop working.');
  assert.equal(deleteNote(true), 'You can undo this right after.');
});

test('a full list says that the next delete takes the oldest', async () => {
  full = true;
  await open();
  assert.ok(shows(FULL_LINE));
  await press('Restore Chili');
  assert.ok(!shows(FULL_LINE), 'there is room again');
});

test('one recipe alone has no button for all', async () => {
  stored = [entry(1, 'Chili')];
  await open();
  assert.ok(noButton('Delete all forever'));
});

test('a list that could not be loaded says why, and Try again reads it', async () => {
  intercept = () => {
    throw new TypeError('fetch failed');
  };
  await open();
  assert.match(alertText(), new RegExp(`^This list could not be loaded\\. ${OFFLINE}`));
  assert.ok(!shows(EMPTY));
  await press('Try again');
  assertFocusOn(button('Try again'), 'it failed again');
  intercept = () => undefined;
  await press('Try again');
  assert.equal(alertText(), null);
  assert.equal(titles().length, 3);
  assertFocusOn(panel());
});

test('Restore says that it runs, and holds the other buttons and every way out meanwhile', async () => {
  const answer = later();
  restore = () => answer.promise;
  await open();
  await press('Restore Lemon Cake');
  const running = button('Restoring… Lemon Cake');
  assert.equal(running.textContent, 'Restoring…');
  assert.equal(running.getAttribute('aria-disabled'), 'true');
  assertFocusOn(running);
  for (const name of ['Restore Chili', 'Delete Chili forever', 'Delete Lemon Cake forever', 'Delete all forever']) {
    assert.ok(button(name).disabled, name);
  }
  await press('Restoring… Lemon Cake');
  assert.deepEqual(restored, [idOf(2)], 'sent once');

  await escape();
  await press('Close');
  fireEvent.mouseDown(dialog());
  fireEvent.click(dialog());
  await back();
  assert.equal(closed, 0);
  assert.ok(dialog());
  running.focus();

  answer.resolve({ recipe: {}, etag: null, newId: false });
  await settle();
  assert.deepEqual(titles(), ['Chili', 'Pot Roast']);
  assert.equal(status(), '“Lemon Cake” is back in your recipes.');
  assertFocusOn(button('Restore Pot Roast'), 'the next row');
  await back();
  assert.equal(closed, 1, 'Back closes it again');
  assert.equal(dialog(), null);
});

test('after the last row the focus goes to the one before, and after the only one to the window', async () => {
  stored = stored.slice(0, 2);
  await open();
  await press('Restore Lemon Cake');
  assertFocusOn(button('Restore Chili'));
  await press('Restore Chili');
  assertFocusOn(panel());
  assert.ok(shows(EMPTY));
  assert.equal(status(), '“Chili” is back in your recipes.');
});

test('a user who has moved on keeps the focus', async () => {
  const answer = later();
  restore = () => answer.promise;
  await open();
  await press('Restore Chili');
  button('Close').focus();
  answer.resolve({ recipe: {}, etag: null, newId: false });
  await settle();
  assertFocusOn(button('Close'));
});

test('a recipe whose place was taken is said to be beside the other', async () => {
  restore = async () => ({ recipe: {}, etag: null, newId: true });
  await open();
  await press('Restore Chili');
  assert.equal(status(), '“Chili” is back, beside the one you already have.');
});

test('a recipe that was not put back stays, with the reason under it', async () => {
  const reasons = [
    [
      new RestoreRefusedError('x', 'recipes'),
      'Not restored. You have 1,000 recipes, the most there can be. Delete one first.',
    ],
    [new RestoreRefusedError('x', 'storage'), 'Not restored. There is no room for it. Delete a few recipes first.'],
    [
      new RestoreRefusedError('x', 'photos'),
      'Not restored. 100 of your recipes have a photo, the most there can be. Remove a photo first.',
    ],
    [new ApiError('The API says why', 422), 'Not restored. The API says why.'],
    // Nobody knows, so it must not say that it was not restored.
    [new TypeError('fetch failed'), `We do not know if it worked. ${OFFLINE}`],
    [new ApiError('The recipe service is busy', 503), 'We do not know if it worked. The recipe service is busy.'],
    [
      new ApiError('Too many requests', 429, { earlierAttemptMayHaveApplied: true }),
      'We do not know if it worked. Too many requests.',
    ],
    [new RequestTimeoutError(30_000), UNCLEAR],
    [new SyntaxError('Unexpected end of JSON input'), UNCLEAR],
  ];
  await open();
  for (const [error, text] of reasons) {
    restore = async () => {
      throw error;
    };
    await press('Restore Lemon Cake');
    assert.equal(alertText(), text);
    assert.match(document.querySelectorAll('.rd-row')[1].textContent, /Lemon Cake/);
    assert.ok(document.querySelectorAll('.rd-row')[1].contains(within(dialog()).getByRole('alert')));
    assert.equal(titles().length, 3);
    assert.equal(status(), '');
    assertFocusOn(button('Restore Lemon Cake'));
  }
  assert.equal(refreshes, 0);
  restore = async () => ({ recipe: {}, etag: null, newId: false });
  await press('Restore Lemon Cake');
  assert.equal(alertText(), null, 'the next action takes the old reason away');
});

test('a recipe that is gone elsewhere leaves the list, and the recipes are read again', async () => {
  await open();
  for (const [at, [code, title]] of [[404, 'Chili'], [409, 'Lemon Cake'], [412, 'Pot Roast']].entries()) {
    restore = async () => {
      throw new ApiError('Not found.', code);
    };
    await press(`Restore ${title}`);
    assert.equal(status(), `“${title}” is no longer here. It was put back or removed on another device.`);
    assert.ok(!titles().includes(title));
    assert.equal(alertText(), null);
    assert.equal(refreshes, at + 1);
  }
});

test('Delete forever asks first, and the question has the focus, not its red button', async () => {
  await open();
  await press('Delete Chili forever');
  const question = within(dialog()).getByRole('group', { name: 'Delete “Chili” forever? This cannot be undone.' });
  assertFocusOn(question);
  assert.deepEqual(removals(), []);
  await press('Cancel');
  assertFocusOn(button('Delete Chili forever'));

  await press('Delete Chili forever');
  await press('Delete forever');
  assert.deepEqual(removals(), [`DELETE /api/deleted-recipes/${idOf(1)}`]);
  assert.deepEqual(titles(), ['Lemon Cake', 'Pot Roast']);
  assert.equal(status(), '“Chili” is deleted forever.');
  assertFocusOn(button('Restore Lemon Cake'));
  assert.equal(refreshes, 0);
});

test('a delete that failed says so under its row, and never that nothing was done when nobody knows', async () => {
  await open();
  for (const [answer, text] of [
    [() => json(403, { error: 'Not now' }), 'Not deleted. Not now.'],
    [() => Promise.reject(new TypeError('fetch failed')), `We do not know if it is deleted. ${OFFLINE}`],
  ]) {
    intercept = answer;
    await press('Delete Chili forever');
    await press('Delete forever');
    assert.equal(alertText(), text);
    assert.equal(titles().length, 3);
    assertFocusOn(button('Delete Chili forever'));
  }
});

test('the second click of a double click answers nothing and puts nothing else back', async () => {
  await open();
  await press('Delete Chili forever');
  await press('Delete forever', 2);
  await press('Cancel', 2);
  assert.deepEqual(removals(), []);
  assert.ok(button('Delete forever'), 'the question still waits for an answer');
  await press('Cancel');
  await press('Restore Chili');
  await press('Restore Lemon Cake', 2);
  assert.deepEqual(restored, [idOf(1)]);
  await press('Delete all forever');
  await press('Delete all', 2);
  assert.deepEqual(removals(), []);
});

test('a held Enter key puts back one recipe, not one after the other', async () => {
  await open();
  await press('Restore Chili');
  const next = button('Restore Lemon Cake');
  assertFocusOn(next);
  assert.equal(fireEvent.keyDown(next, { key: 'Enter', repeat: true }), false, 'the browser makes no click of it');
  assert.equal(fireEvent.keyDown(next, { key: 'Enter' }), true);
});

test('Escape closes the question first, then the window, and the opener has the focus again', async () => {
  const opener = await open();
  await press('Delete Lemon Cake forever');
  await escape();
  assert.ok(noButton('Delete forever'));
  assert.equal(closed, 0);
  assertFocusOn(button('Delete Lemon Cake forever'));
  await press('Delete all forever');
  await escape();
  assert.equal(closed, 0);
  assertFocusOn(button('Delete all forever'));
  await escape();
  assert.equal(closed, 1);
  assertFocusOn(opener);
});

test('one question at a time: the next one takes the place and the focus of the one before', async () => {
  await open();
  await press('Delete Pot Roast forever');
  await press('Delete Chili forever');
  assert.equal(within(dialog()).getAllByRole('group').length, 1);
  assert.match(document.activeElement.textContent, /^Delete “Chili” forever\?/);
  await press('Delete all forever');
  assert.equal(within(dialog()).getAllByRole('group').length, 1);
  assert.match(document.activeElement.textContent, /^Delete all 3 recipes here forever\?/);
});

test('Delete all asks with the number, and leaves an empty list', async () => {
  await open();
  await press('Delete all forever');
  const question = within(dialog()).getByRole('group');
  assertFocusOn(question);
  assert.ok(question.textContent.startsWith('Delete all 3 recipes here forever? This cannot be undone.'));
  await press('Delete all');
  assert.deepEqual(removals(), [EMPTY_ALL]);
  assert.equal(status(), 'Recently deleted is empty.');
  assert.ok(shows(EMPTY));
  assert.ok(!shows(TOP_LINE));
  assertFocusOn(panel());
});

test('Delete all that stopped part-way shows what is left, and says why', async () => {
  await open();
  intercept = (line) => {
    if (line !== EMPTY_ALL) return undefined;
    stored = stored.slice(0, 2);
    return json(500, { error: 'Internal server error.' });
  };
  await press('Delete all forever');
  await press('Delete all');
  assert.deepEqual(titles(), ['Chili', 'Lemon Cake']);
  assert.equal(
    alertText(),
    'Not everything was deleted. Something went wrong in the recipe service. Please try again.'
  );
  assert.equal(status(), '');
  assertFocusOn(button('Delete all forever'));
});

test('Delete all whose answer was lost says that the list is empty when it is', async () => {
  await open();
  intercept = (line) => {
    if (line !== EMPTY_ALL) return undefined;
    stored = [];
    throw new TypeError('fetch failed');
  };
  await press('Delete all forever');
  await press('Delete all');
  assert.equal(status(), 'Recently deleted is empty.');
  assert.equal(alertText(), null);
});

test('when what is left cannot be read either, the list stays and nothing is said to be deleted', async () => {
  await open();
  // The list is read once more before the delete; that read succeeds here.
  let isSent = false;
  intercept = (line) => {
    isSent ||= line === EMPTY_ALL;
    if (isSent) throw new TypeError('fetch failed');
  };
  await press('Delete all forever');
  await press('Delete all');
  assert.equal(titles().length, 3);
  assert.equal(alertText(), `We do not know if everything was deleted. ${OFFLINE}`);

  isSent = false;
  intercept = (line) => {
    isSent ||= line === EMPTY_ALL;
    if (line === EMPTY_ALL) return json(403, { error: 'Not now' });
    if (isSent) throw new TypeError('fetch failed');
  };
  await press('Delete all forever');
  await press('Delete all');
  assert.equal(alertText(), 'Not everything was deleted. Not now.', 'a clear refusal is no doubt');
});

test('Delete all whose outcome is unclear does say so when something is seen to be left', async () => {
  await open();
  intercept = (line) => (line === EMPTY_ALL ? json(503, { error: 'Busy' }) : undefined);
  await press('Delete all forever');
  await press('Delete all');
  assert.equal(alertText(), 'Not everything was deleted. Busy.');
});

test('an answer that comes after sign-out changes nothing and starts nothing', async () => {
  const answers = { load: later(), restore: later(), remove: later() };
  /** Signs out while the action runs, and lets its answer come. */
  const signOutDuring = async (answer, send) => {
    await act(async () => setCurrentSession(null));
    send(answer);
    await settle();
  };

  intercept = () => answers.load.promise;
  await open();
  await signOutDuring(answers.load, ({ resolve }) => resolve(json(200, { recipes: stored, full })));
  assert.deepEqual(titles(), []);
  cleanup();

  for (const [name, start, send] of [
    ['restored', ['Restore Chili'], ({ resolve }) => resolve({ recipe: {}, etag: null, newId: false })],
    ['gone', ['Restore Chili'], ({ reject }) => reject(new ApiError('Not found.', 404))],
    ['failed', ['Restore Chili'], ({ reject }) => reject(new TypeError('fetch failed'))],
  ]) {
    setCurrentSession({ isAuthenticated: true, userId: 'one' });
    intercept = () => undefined;
    const answer = later();
    restore = () => answer.promise;
    await open();
    for (const pressed of start) await press(pressed);
    await signOutDuring(answer, send);
    assert.equal(titles().length, 3, name);
    assert.equal(status(), '', name);
    assert.equal(alertText(), null, name);
    assert.equal(refreshes, 0, name);
    restored = [];
    await press('Restore Lemon Cake');
    assert.deepEqual(restored, [], `${name}: nothing starts for the next person`);
    cleanup();
  }

  setCurrentSession({ isAuthenticated: true, userId: 'one' });
  await open();
  intercept = () => answers.remove.promise;
  await press('Delete Chili forever');
  await press('Delete forever');
  await signOutDuring(answers.remove, ({ resolve }) => resolve(gone()));
  assert.equal(titles().length, 3);
  assert.equal(status(), '');
  assert.equal(alertText(), null);
});

test('it is read anew at each opening', async () => {
  const opener = await open();
  await press('Restore Chili');
  await press('Close');
  stored = [entry(9, 'Soup')];
  fireEvent.click(opener);
  await settle();
  assert.deepEqual(titles(), ['Soup']);
  assert.equal(status(), '');
});

test('a hostile title is only text, wherever it stands', async () => {
  const hostile = [
    '<img src=x onerror="window.hacked=1">',
    '"><script>window.hacked=1</script>',
    '${title} $& $1 {{title}}',
    'x'.repeat(200),
  ];
  stored = hostile.map((title, at) => entry(at + 1, title));
  await open();
  assert.deepEqual(titles(), hostile);
  for (const title of hostile) {
    await press(`Delete ${title} forever`);
    assert.ok(within(dialog()).getByRole('group').textContent.startsWith(`Delete “${title}” forever?`));
    await press('Cancel');
    await press(`Restore ${title}`);
    assert.equal(status(), `“${title}” is back in your recipes.`);
  }
  assert.equal(document.querySelector('.rd-content img, .rd-content script'), null);
  assert.equal(window.hacked, undefined);
});
