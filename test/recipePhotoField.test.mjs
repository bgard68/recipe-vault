// The recipe form's Photo field: choosing, pasting and dropping a picture, removing it, what is said about
// it, what saving is told to do, and that text still goes where it always went.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { startDemo } from '../src/api/authDemo.ts';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { putPhoto } from '../src/api/photosApi.ts';
import { RecipeFormModal } from '../src/components/RecipeFormModal.tsx';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { PhotoNotSavedError } from '../src/hooks/recipePhotoSave.ts';
import { PhotoFileError } from '../src/utils/shrinkPhoto.ts';
import { bytesOf, installFakeCaches, jpegOf } from './support/photos.mjs';

window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const NOT_A_PICTURE = "That file isn't a picture we can use. Choose a JPG, PNG or WebP.";
const NOTHING_TO_PASTE = "There's no picture to paste. Copy one first.";
const [SAMPLE] = DEMO_RECIPES;

const { createObjectURL, revokeObjectURL } = URL;
const realConfirm = window.confirm;
const realError = console.error;
let fake;
let openUrls;
let questions;
let scrolls;

beforeEach(() => {
  fake = installFakeCaches();
  startDemo();
  console.error = () => undefined; // Failures are logged by design.
  questions = [];
  window.confirm = (question) => {
    questions.push(question);
    return false;
  };
  openUrls = new Set();
  let made = 0;
  URL.createObjectURL = () => {
    made += 1;
    openUrls.add(`blob:http://localhost/${made}`);
    return `blob:http://localhost/${made}`;
  };
  URL.revokeObjectURL = (url) => openUrls.delete(url);
  scrolls = 0;
  Element.prototype.scrollIntoView = function () {
    if (this.classList.contains('photo-field')) scrolls += 1;
  };
});
afterEach(() => {
  cleanup();
  setCurrentSession(null);
  localStorage.clear();
  fake.remove();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  delete Element.prototype.scrollIntoView;
  window.confirm = realConfirm;
  console.error = realError;
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));
const fileOf = (name, type = 'image/png') => new File(['x'], name, { type });

/** The form, with a shrinkPhoto that each test finishes itself, by the file's name. */
async function openForm({ initial = null, saving = false, failWith = null } = {}) {
  const work = new Map();
  const saved = [];
  const props = {
    initial,
    onCancel: () => saved.push('cancelled'),
    // `failWith` is the first save's failure.
    onSubmit: async (input, photo) => {
      saved.push({ title: input.title, photo });
      if (failWith && saved.length === 1) throw failWith;
    },
    shrink: (file) => new Promise((resolve, reject) => work.set(file.name, { resolve, reject })),
  };
  const view = render(h(RecipeFormModal, { ...props, saving }));
  await settle();
  return {
    saved,
    work,
    unmount: view.unmount,
    setSaving: (now) => view.rerender(h(RecipeFormModal, { ...props, saving: now })),
    ready: (name, jpeg = jpegOf()) => act(async () => work.get(name).resolve(jpeg)),
    refuse: (name, error) => act(async () => work.get(name).reject(error)),
  };
}

const field = () => screen.getByRole('group', { name: 'Photo (optional)' });
const button = (name) => screen.getByRole('button', { name });
const input = (name) => document.querySelector(`[name="${name}"]`);
const preview = () => screen.queryByAltText('Your photo');
const announced = () => field().querySelector('[aria-live="polite"]').textContent;
const problem = () => field().querySelector('[role="alert"]')?.textContent ?? null;
const pick = (file) => act(async () => void fireEvent.change(input('photoFile'), { target: { files: [file] } }));
const submit = () => act(async () => void fireEvent.submit(document.querySelector('form')));

/** Pastes on an element; true when the form took it, so that the browser pastes nothing itself. */
async function paste(target, { text = '', files = [] }) {
  const event = createEvent.paste(target, {
    clipboardData: { files, getData: (type) => (type === 'text/plain' ? text : ''), types: [] },
  });
  await act(async () => void fireEvent(target, event));
  return event.defaultPrevented;
}
async function drag(name, target, files, relatedTarget = null) {
  const event = createEvent[name](target, { dataTransfer: { files, types: files.length ? ['Files'] : ['text/plain'] } });
  // happy-dom's drag events have none, though a browser's do.
  Object.defineProperty(event, 'relatedTarget', { value: relatedTarget });
  await act(async () => void fireEvent(target, event));
  return event.defaultPrevented;
}

test('a chosen picture is shown, said, and given to the save', async () => {
  const form = await openForm();
  assert.equal(problem(), null);
  assert.ok(field().textContent.includes('Or copy a picture and paste it here (Ctrl+V), or drop it here.'));
  assert.ok(field().textContent.includes('Pick one from your phone, or take one now.'));
  await pick(fileOf('a.png'));
  assert.equal(announced(), 'Preparing photo...');
  assert.equal(button('Create Recipe').disabled, true, 'the recipe could be saved without its picture');
  const jpeg = jpegOf(5);
  await form.ready('a.png', jpeg);
  assert.equal(announced(), 'Photo added.');
  assert.match(preview().getAttribute('src'), /^blob:/);
  assert.ok(field().textContent.includes('Saved when you press Create Recipe.'));
  assert.equal(document.activeElement, button('Change photo'));
  fireEvent.change(input('title'), { target: { value: 'Pie' } });
  await submit();
  assert.deepEqual(form.saved, [{ title: 'Pie', photo: { kind: 'set', jpeg } }]);
});

/** The lines under the buttons that can be seen. */
const lines = () =>
  [...field().querySelectorAll('.photo-field-controls > p')]
    .filter((p) => !p.hidden && !p.classList.contains('sr-only'))
    .map((p) => p.textContent);

test('one line at a time is shown, and what was done is only announced', async () => {
  const { recipe } = await putPhoto(SAMPLE.id, jpegOf());
  const form = await openForm({ initial: recipe });
  assert.deepEqual(lines(), ['Saved when you press Save Changes.']);
  await pick(fileOf('a.png'));
  assert.deepEqual(lines(), ['Preparing photo...']);
  const region = field().querySelector('[aria-live="polite"]');
  await form.ready('a.png');
  assert.deepEqual(lines(), ['Saved when you press Save Changes.']);
  assert.equal(announced(), 'Photo added.');
  fireEvent.click(button('Remove photo'));
  assert.deepEqual(lines(), ['Removed when you press Save Changes.']);
  assert.equal(announced(), 'Photo removed.');
  assert.equal(field().querySelector('[aria-live="polite"]'), region, 'a new region may not be announced');
});

test('Enter in the title does not save while the picture is being prepared', async () => {
  const form = await openForm({ initial: SAMPLE });
  await pick(fileOf('a.png'));
  await submit();
  assert.deepEqual(form.saved, []);
});

test('a file that is no picture is refused in the field, and the picture before it stays', async () => {
  const form = await openForm();
  await pick(fileOf('a.png'));
  await form.ready('a.png');
  const before = preview().getAttribute('src');
  await pick(fileOf('b.svg', 'image/svg+xml'));
  await form.refuse('b.svg', new PhotoFileError('not-a-picture'));
  assert.equal(problem(), NOT_A_PICTURE);
  assert.equal(announced(), '');
  assert.equal(preview().getAttribute('src'), before);
  const described = button('Change photo').getAttribute('aria-describedby').split(' ');
  assert.equal(document.getElementById(described[0]).textContent, NOT_A_PICTURE);
  assert.equal(button('Create Recipe').disabled, false);
});

test('an unexpected failure is told as a picture that did not open, and logged', async () => {
  const logged = [];
  console.error = (...args) => logged.push(args);
  const form = await openForm();
  await pick(fileOf('a.png'));
  await form.refuse('a.png', new TypeError('a bug'));
  assert.equal(problem(), "We couldn't open this picture. Try another one.");
  assert.equal(logged.length, 1);
});

test('only the last of two pictures counts, whichever is ready first', async () => {
  const form = await openForm();
  await pick(fileOf('slow.png'));
  await pick(fileOf('fast.png'));
  await form.ready('fast.png', jpegOf(2));
  const shown = preview().getAttribute('src');
  await form.ready('slow.png', jpegOf(1));
  assert.equal(preview().getAttribute('src'), shown);
  fireEvent.change(input('title'), { target: { value: 'Pie' } });
  await submit();
  assert.deepEqual(await bytesOf(form.saved[0].photo.jpeg), await bytesOf(jpegOf(2)));
});

test('a new picture that is removed again leaves nothing to save and nothing to ask about', async () => {
  const form = await openForm();
  await pick(fileOf('a.png'));
  await form.ready('a.png');
  fireEvent.click(button('Remove photo'));
  assert.equal(announced(), 'Photo removed.');
  assert.equal(document.activeElement, button('Choose a photo'));
  assert.equal(preview(), null);
  assert.equal(openUrls.size, 0, 'the address was not given back');
  fireEvent.click(button('Cancel'));
  assert.deepEqual(questions, []);
  assert.deepEqual(form.saved, ['cancelled']);
});

test('closing with a new picture, or one still being prepared, asks first', async () => {
  const form = await openForm();
  await pick(fileOf('a.png'));
  fireEvent.click(button('Cancel'));
  assert.equal(questions.length, 1);
  await form.ready('a.png');
  fireEvent.click(button('Cancel'));
  assert.equal(questions.length, 2);
  assert.deepEqual(form.saved, []);
  form.unmount();
  assert.equal(openUrls.size, 0);
});

for (const [name, unclear, expected] of [
  ['may have arrived all the same is removed there too', true, { kind: 'remove' }],
  ['was certainly not saved leaves nothing to remove', false, null],
]) {
  test(`a new picture that ${name}`, async () => {
    const cause = new TypeError('Failed to fetch');
    const form = await openForm({ failWith: new PhotoNotSavedError('Your recipe is saved.', { cause, unclear, latest: null }) });
    fireEvent.change(input('title'), { target: { value: 'Pie' } });
    await pick(fileOf('a.png'));
    await form.ready('a.png');
    await submit();
    assert.ok(screen.getByText('Your recipe is saved.'));
    fireEvent.click(button('Remove photo'));
    await submit();
    assert.deepEqual(form.saved.at(-1).photo, expected);
  });
}

test('the stored picture is shown; removing it is a change, and it says so to the save', async () => {
  const { recipe } = await putPhoto(SAMPLE.id, jpegOf());
  const form = await openForm({ initial: { ...recipe, imageUrl: 'https://photos.example.test/a.jpg' } });
  assert.match(preview().getAttribute('src'), /^blob:/);
  assert.ok(field().textContent.includes('Saved when you press Save Changes.'));
  assert.ok(screen.getByText('Your photo is shown instead of this link.'));
  fireEvent.click(button('Remove photo'));
  assert.equal(screen.queryByText('Your photo is shown instead of this link.'), null);
  fireEvent.click(button('Cancel'));
  assert.equal(questions.length, 1);
  await submit();
  assert.deepEqual(form.saved[0].photo, { kind: 'remove' });
});

test('an untouched stored picture is no change', async () => {
  const { recipe } = await putPhoto(SAMPLE.id, jpegOf());
  const form = await openForm({ initial: recipe });
  await submit();
  assert.equal(form.saved[0].photo, null);
});

test('a stored picture that does not load says so and can still be changed or removed', async () => {
  await openForm({ initial: { ...SAMPLE, photo: 'a'.repeat(16) } });
  assert.equal(preview(), null);
  assert.ok(field().textContent.includes("Your photo can't be shown right now."));
  assert.ok(button('Change photo'));
  assert.ok(button('Remove photo'));
});

test('a picture pasted in a text box without text becomes the photo; focus stays, the field is shown', async () => {
  const form = await openForm();
  const notes = input('notes');
  notes.focus();
  assert.equal(await paste(notes, { files: [fileOf('shot.png')] }), true);
  assert.equal(announced(), 'Preparing photo...');
  await form.ready('shot.png');
  assert.ok(preview());
  assert.ok(scrolls > 0);
  assert.equal(document.activeElement, notes);
});

test('text pasted in a text box is left to the browser, also with a picture beside it', async () => {
  const form = await openForm();
  for (const name of ['title', 'notes']) {
    assert.equal(await paste(input(name), { text: 'Soup', files: [fileOf('cells.png')] }), false, name);
    assert.equal(await paste(input(name), { text: 'Soup' }), false, name);
  }
  assert.equal(form.work.size, 0);
  assert.equal(problem(), null);
});

test('a picture beside text becomes the photo when it is pasted outside a text box', async () => {
  const form = await openForm();
  await paste(button('Choose a photo'), { text: 'https://example.test/a.png', files: [fileOf('copied.png')] });
  await form.ready('copied.png');
  assert.ok(preview());
});

test('pasting no picture on the Photo field says so; elsewhere it says nothing', async () => {
  await openForm();
  await paste(input('title'), {});
  assert.equal(problem(), null);
  await paste(button('Choose a photo'), { text: 'Soup' });
  assert.equal(problem(), NOTHING_TO_PASTE);
});

test('a file dropped on the field becomes the photo, the first of several', async () => {
  const form = await openForm();
  const files = [fileOf('a.png'), fileOf('b.png')];
  assert.equal(await drag('dragOver', field(), files), true);
  assert.ok(field().classList.contains('is-dragging'));
  await drag('dragLeave', field(), files, button('Choose a photo'));
  assert.ok(field().classList.contains('is-dragging'), 'the outline flickers over the button');
  await drag('dragLeave', field(), files, input('notes'));
  assert.ok(!field().classList.contains('is-dragging'), 'the outline stays');
  await drag('dragOver', field(), files);
  assert.equal(await drag('drop', field(), files), true);
  assert.ok(!field().classList.contains('is-dragging'));
  assert.deepEqual([...form.work.keys()], ['a.png']);
});

test('a file dropped beside the field does not open in place of the page; dragged text is left alone', async () => {
  const form = await openForm();
  assert.equal(await drag('drop', input('notes'), [fileOf('a.png')]), true);
  assert.equal(await drag('dragOver', document.body, [fileOf('a.png')]), true);
  assert.equal(form.work.size, 0);
  assert.equal(await drag('drop', input('notes'), []), false);
  form.unmount();
  assert.equal(await drag('drop', document.body, [fileOf('a.png')]), false, 'the form is closed');
});

test('while the form is saving the picture cannot be changed', async () => {
  const form = await openForm();
  form.setSaving(true);
  assert.equal(button('Choose a photo').disabled, true);
  await paste(input('title'), { files: [fileOf('a.png')] });
  await drag('drop', field(), [fileOf('b.png')]);
  assert.equal(form.work.size, 0);
});
