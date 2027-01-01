// The question about notes and photo before a recipe goes in the demo: nothing is ticked that the demo does
// not show already, and nothing goes out that was not ticked while it was on screen.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import { replacePhotoDependenciesForTests } from '../src/api/photosApi.ts';
import { IncludeDialog } from '../src/components/IncludeDialog.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { asNewRecipe } from '../src/utils/builtInRecipes.ts';
import { contentToSend, questionFor } from '../src/utils/demoRows.ts';
import { jpegOf } from './support/photos.mjs';

const PHOTO = 'aaaaaaaaaaaaaaaa';
const OTHER_PHOTO = 'bbbbbbbbbbbbbbbb';
const NOTES = 'Less sugar for Dad.';
const BUILT_IN = DEMO_RECIPES.find(({ notes }) => notes.trim() !== '');

const soup = (extra = {}) => ({
  ...asNewRecipe(BUILT_IN),
  id: 'a',
  userId: 'owner',
  title: 'Soup',
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...extra,
});
const publication = (extra = {}) => ({
  recipeId: 'a',
  publicId: 'seed-pub-0000000000000001',
  title: 'Soup',
  inDemo: true,
  forNewAccounts: false,
  includesNotes: false,
  photo: null,
  publishedAt: '2026-01-02T00:00:00Z',
  changed: false,
  notesChanged: false,
  photoChanged: false,
  ...extra,
});
const standsFor = (extra = {}) => ({
  builtIn: BUILT_IN,
  link: { builtInId: BUILT_IN.id, recipeId: 'a', hidden: false, copiedPhoto: null, keepBoth: [], ...extra },
});

const realConsoleError = console.error;
const { createObjectURL, revokeObjectURL } = URL;
let restorePhotos;
/** What the API says when it is asked for a photo. */
let photoAnswer;
let answers;
let closed;

beforeEach(() => {
  window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
  answers = [];
  closed = 0;
  photoAnswer = () =>
    new Response(jpegOf(), { status: 200, headers: { 'Content-Type': 'image/jpeg', ETag: `"${PHOTO}"` } });
  console.error = () => undefined; // The failures scripted here are logged by design.
  URL.createObjectURL = () => 'blob:http://localhost/1';
  URL.revokeObjectURL = () => undefined;
  const fetch = async () => photoAnswer();
  restorePhotos = replacePhotoDependenciesForTests({
    getToken: async () => 'token',
    retry: { fetch, sleep: async () => undefined, random: () => 0 },
  });
});
afterEach(() => {
  cleanup();
  restorePhotos();
  console.error = realConsoleError;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

function open(props = {}) {
  const all = {
    recipe: soup({ notes: NOTES }),
    purpose: 'put',
    publication: undefined,
    standsFor: null,
    latest: { status: 'ready', readingAgain: false },
    busy: false,
    waits: false,
    problem: null,
    onAnswer: (content) => answers.push(content),
    onClose: () => closed++,
    onTryAgain: () => undefined,
    ...props,
  };
  const { rerender } = render(h(IncludeDialog, all));
  return (changed) => rerender(h(IncludeDialog, { ...all, ...changed }));
}
const box = (name) => screen.queryByRole('checkbox', { name });
const button = (name) => screen.getByRole('button', { name });
const status = () => screen.getByRole('status').textContent;

test('the title and the main button say what was asked for', () => {
  const expected = [
    ['put', 'Put “Soup” in the demo?', 'Put in the demo'],
    ['update', 'Update “Soup” in the demo?', 'Update the demo'],
    ['options', 'Notes and photo of “Soup”', 'Update the demo'],
    ['give', 'Give “Soup” to new accounts?', 'Give to new accounts'],
  ];
  for (const [purpose, title, send] of expected) {
    open({ purpose });
    assert.ok(screen.getByRole('dialog', { name: title }));
    assert.ok(button(send));
    assert.ok(screen.getByText('Anyone can see it, without signing in.'));
    cleanup();
  }
});

test('the notes are shown, nothing is ticked, and nothing ticked is an answer', () => {
  open();
  assert.equal(box('Show my notes').checked, false);
  assert.equal(box('Show my photo'), null);
  assert.ok(screen.getByText(NOTES));
  fireEvent.click(button('Put in the demo'));
  assert.deepEqual(answers, [{ notes: null, photo: null }]);
  fireEvent.click(box('Show my notes'));
  fireEvent.click(button('Put in the demo'));
  assert.deepEqual(answers.at(-1), { notes: NOTES, photo: null });
});

test('the photo can be ticked only once it is on screen', async () => {
  let answer;
  photoAnswer = () => new Promise((resolve) => (answer = resolve));
  open({ recipe: soup({ photo: PHOTO }) });
  assert.ok(box('Show my photo').disabled);
  await waitFor(() => assert.ok(answer));
  await act(async () =>
    answer(new Response(jpegOf(), { status: 200, headers: { 'Content-Type': 'image/jpeg', ETag: `"${PHOTO}"` } }))
  );
  await waitFor(() => assert.equal(box('Show my photo').disabled, false));
  assert.equal(box('Show my photo').checked, false);
  fireEvent.click(box('Show my photo'));
  fireEvent.click(button('Put in the demo'));
  assert.deepEqual(answers, [{ notes: null, photo: PHOTO }]);
});

test('a photo that cannot be shown is not sent, also when it is in the demo now', async () => {
  photoAnswer = () => new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
  open({ recipe: soup({ photo: PHOTO }), purpose: 'options', publication: publication({ photo: PHOTO }) });
  await screen.findByText('Your photo could not be loaded, so it is left out.');
  assert.equal(box('Show my photo').checked, false);
  fireEvent.click(button('Update the demo'));
  assert.deepEqual(answers, [{ notes: null, photo: null }]);
});

test('only exactly what the demo shows now starts ticked', () => {
  const recipe = soup({ notes: NOTES });
  open({ recipe, publication: publication({ includesNotes: true }) });
  assert.equal(box('Show my notes').checked, true);
  cleanup();
  open({ recipe, publication: publication({ includesNotes: true, changed: true, notesChanged: true }) });
  assert.equal(box('Show my notes').checked, false);
  assert.ok(screen.getByText('Your notes changed. Tick the box to show these.'));
  cleanup();
  // For new accounts only, or turned off: not in the demo now.
  open({ recipe, publication: publication({ includesNotes: true, inDemo: false, forNewAccounts: true }) });
  assert.equal(box('Show my notes').checked, false);
  cleanup();
  open({ recipe, publication: publication({ includesNotes: true }), standsFor: standsFor({ hidden: true }) });
  assert.equal(box('Show my notes').checked, false);
});

test('notes that change after they were ticked are not ticked any more, and the other choice stays', async () => {
  const recipe = soup({ notes: NOTES, photo: PHOTO });
  const rerender = open({ recipe });
  await waitFor(() => assert.equal(box('Show my photo').disabled, false));
  fireEvent.click(box('Show my photo'));
  fireEvent.click(box('Show my notes'));
  rerender({ latest: { status: 'ready', readingAgain: true }, problem: 'They changed.' });
  assert.equal(status(), 'Reading your recipe again…');
  assert.ok(button('Put in the demo').disabled);
  rerender({ recipe: { ...recipe, notes: 'Dad is ill.' }, problem: 'They changed.' });
  assert.equal(screen.getByRole('alert').textContent, 'They changed.');
  assert.equal(box('Show my notes').checked, false);
  assert.equal(box('Show my photo').checked, true);
  fireEvent.click(button('Put in the demo'));
  assert.deepEqual(answers, [{ notes: null, photo: PHOTO }]);
});

test('while it saves the window stays open and says so', () => {
  const rerender = open();
  rerender({ busy: true });
  assert.equal(status(), 'Saving…');
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  fireEvent.click(button('Close'));
  assert.equal(closed, 0);
  assert.ok(button('Put in the demo').disabled);
  rerender({ problem: 'No connection.' });
  assert.equal(screen.getByRole('alert').textContent, 'No connection.');
  fireEvent.click(button('Cancel'));
  assert.equal(closed, 1);
});

test('nothing can be chosen before the recipe was read, nor sent while another action runs', () => {
  const rerender = open({ latest: { status: 'loading' } });
  assert.equal(status(), 'Loading…');
  assert.equal(box('Show my notes'), null);
  rerender({ latest: { status: 'failed', problem: 'No connection.' } });
  assert.equal(screen.getByRole('alert').textContent, 'No connection.');
  assert.ok(button('Try again'));
  rerender({ latest: { status: 'ready', readingAgain: false }, waits: true });
  assert.ok(button('Put in the demo').disabled);
});

test("what came with the app is not asked about, and goes along", () => {
  const copy = soup({ notes: BUILT_IN.notes, photo: PHOTO });
  const withApp = standsFor({ copiedPhoto: PHOTO });
  open({ recipe: copy, purpose: 'update', standsFor: withApp });
  assert.equal(box('Show my notes'), null);
  assert.equal(box('Show my photo'), null);
  fireEvent.click(button('Update the demo'));
  assert.deepEqual(answers, [{ notes: null, photo: null }]);
  assert.deepEqual(contentToSend(copy, withApp, questionFor('update', copy, withApp, undefined).parts, answers[0]), {
    notes: BUILT_IN.notes,
    photo: null,
    appPhoto: true,
  });
});

test('it is asked only for notes or a photo that are not in the demo yet', () => {
  const asks = (recipe, one, stands = null) => questionFor(one ? 'update' : 'put', recipe, stands, one).asks;
  assert.equal(asks(soup()), false);
  assert.equal(asks(soup({ notes: '  \n' })), false);
  assert.equal(asks(soup({ notes: NOTES })), true);
  assert.equal(asks(soup({ photo: PHOTO })), true);
  assert.equal(asks(soup({ notes: NOTES }), publication({ includesNotes: true })), false);
  assert.equal(asks(soup({ photo: PHOTO }), publication({ photo: PHOTO })), false);
  assert.equal(asks(soup({ photo: PHOTO }), publication({ photo: OTHER_PHOTO, photoChanged: true })), true);
  const withApp = standsFor({ copiedPhoto: PHOTO });
  assert.equal(asks(soup({ notes: BUILT_IN.notes, photo: PHOTO }), undefined, withApp), false);
  assert.equal(asks(soup({ notes: NOTES, photo: PHOTO }), undefined, withApp), true);
  assert.equal(asks(soup({ notes: BUILT_IN.notes, photo: OTHER_PHOTO }), undefined, withApp), true);
  // The same words in a recipe that stands for nothing are the owner's own.
  assert.equal(asks(soup({ notes: BUILT_IN.notes })), true);
  // Left out before, or gone by now: not asked about again.
  assert.equal(asks(soup({ notes: NOTES, photo: PHOTO }), publication({ changed: true })), false);
  const both = { changed: true, includesNotes: true, notesChanged: true, photo: PHOTO, photoChanged: true };
  assert.equal(asks(soup(), publication(both)), false);
  // For new accounts only, or turned off since: it is asked again before it goes in the demo.
  const given = publication({ includesNotes: true, inDemo: false, forNewAccounts: true });
  assert.equal(questionFor('put', soup({ notes: NOTES }), null, given).asks, true);
});

test('for new accounts the photo of a starter is no question, and of any other recipe it is', () => {
  const [starter] = INITIAL_RECIPES;
  const stands = { builtIn: starter, link: { ...standsFor().link, builtInId: starter.id } };
  const copy = (extra) => ({ ...soup(extra), ...asNewRecipe(starter), ...extra });
  const give = (recipe, one = stands) => questionFor('give', recipe, one, undefined);
  assert.equal(give(copy({ photo: PHOTO })).asks, false);
  assert.equal(give(copy({ photo: PHOTO })).parts.photo, 'none');
  assert.deepEqual(give(copy({ photo: PHOTO, notes: NOTES })).lookAt, { notes: true, photo: false });
  assert.equal(give(soup({ photo: PHOTO }), null).asks, true);
  // In the demo the photo does show.
  assert.equal(questionFor('put', copy({ photo: PHOTO }), stands, undefined).asks, true);
  open({ recipe: copy({ photo: PHOTO, notes: NOTES }), purpose: 'give', standsFor: stands });
  assert.equal(box('Show my photo'), null);
  assert.ok(box('Show my notes'));
});

test('an update for new accounts compares with what they get, and keeps its title until the window closes', () => {
  const recipe = soup({ notes: NOTES });
  const given = publication({ inDemo: false, forNewAccounts: true, includesNotes: true, changed: true });
  assert.equal(questionFor('update', recipe, null, given).place, 'newAccounts');
  assert.equal(questionFor('update', recipe, null, given).parts.notes, 'shown');
  const rerender = open({ recipe, purpose: 'update', publication: { ...given, notesChanged: true } });
  assert.ok(screen.getByRole('dialog', { name: 'Update “Soup” for new accounts?' }));
  assert.equal(box('Show my notes').checked, false);
  assert.ok(button('Update'));
  rerender({ publication: { ...given, inDemo: true } });
  assert.ok(screen.getByRole('dialog', { name: 'Update “Soup” for new accounts?' }));
});

test('without an answer only what the demo shows already goes out', () => {
  const sends = (recipe, one, stands = null) =>
    contentToSend(recipe, stands, questionFor('update', recipe, stands, one).parts);
  const both = soup({ notes: NOTES, photo: PHOTO });
  assert.deepEqual(sends(both), { notes: null, photo: null, appPhoto: false });
  assert.deepEqual(sends(both, publication({ includesNotes: true, photo: PHOTO })), {
    notes: NOTES,
    photo: PHOTO,
    appPhoto: false,
  });
  const changed = { includesNotes: true, notesChanged: true, photo: OTHER_PHOTO, photoChanged: true };
  assert.deepEqual(sends(both, publication(changed)), { notes: null, photo: null, appPhoto: false });
});
