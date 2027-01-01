// What a cook reads when something fails: never the browser's, the API's or Microsoft's own technical
// words, and only the names that the buttons and fields really have.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement as h } from 'react';
import { AuthScreen } from '../src/components/AuthScreen.tsx';
import { RecipeDetailFooter } from '../src/components/RecipeDetailFooter.tsx';
import { savePhotoChange } from '../src/hooks/recipePhotoSave.ts';
import { ApiError, errorMessage, formSaveErrorMessage, requestErrorMessage, RequestTimeoutError } from '../src/utils/errors.ts';
import { importMessage } from '../src/utils/importMessage.ts';

const noop = () => {};
const realConsoleError = console.error;
afterEach(() => {
  cleanup();
  console.error = realConsoleError;
});

const UNREACHABLE = 'The recipe service could not be reached. Check your connection.';
const SERVICE_FAILED = 'Something went wrong in the recipe service. Please try again.';

test('a lost connection is told in the words of the page, whatever the browser calls it', () => {
  for (const words of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) {
    assert.equal(requestErrorMessage(new TypeError(words), 'Could not delete recipe'), UNREACHABLE);
    assert.equal(
      formSaveErrorMessage(new TypeError(words), true),
      'The recipe service could not be reached, so this recipe may or may not be saved. What you typed is still here. Check your connection, then save it again without changes: that cannot make a second copy.'
    );
    assert.equal(formSaveErrorMessage(new TypeError(words), false), UNREACHABLE);
  }
});

test('a new recipe that got no answer in time may be saved too; an edit says only to try again', () => {
  const timeout = new RequestTimeoutError(30_000, new Error('timeout'));
  assert.equal(
    formSaveErrorMessage(timeout, true),
    'The recipe service did not answer in time, so this recipe may or may not be saved. What you typed is still here. Check your connection, then save it again without changes: that cannot make a second copy.'
  );
  assert.equal(formSaveErrorMessage(timeout, false), 'The recipe service did not answer within 30 seconds. Please try again.');
});

test('a new recipe whose first try got no answer may be saved, also when the last one was a server error', () => {
  const after = (earlierAttemptMayHaveApplied) => new ApiError('Internal server error.', 500, { retried: true, earlierAttemptMayHaveApplied });
  assert.equal(
    formSaveErrorMessage(after(true), true),
    'Something went wrong in the recipe service, so this recipe may or may not be saved. What you typed is still here. Wait a minute, then save it again without changes: that cannot make a second copy.'
  );
  assert.equal(formSaveErrorMessage(after(false), true), SERVICE_FAILED);
  assert.equal(formSaveErrorMessage(after(true), false), SERVICE_FAILED);
});

test("the API's technical messages become plain ones, and its plain ones stay", () => {
  for (const [status, technical, plain] of [
    [401, 'Authentication required.', 'Your sign-in could not be renewed. Try again. If that does not help, sign out and sign in again.'],
    [500, 'Internal server error.', SERVICE_FAILED],
    [502, 'Request failed (502)', SERVICE_FAILED],
    [400, 'imageUrl must be an http(s) URL.', 'Photo URL must be a full web address that starts with https://.'],
    [400, 'sourceUrl must be an https URL.', 'Source URL must be a full web address that starts with https://.'],
    [400, 'imageUrl must be at most 2048 characters.', 'Photo URL must be at most 2048 characters.'],
    [400, 'Recipe 3: sourceUrl must be an https URL.', 'Recipe 3: Source URL must be a full web address that starts with https://.'],
    [413, 'Request body is larger than 65536 bytes.', 'This recipe is too large to save. Shorten its text and try again.'],
    [401, 'Please sign in.', 'Please sign in.'],
    [400, 'Title is required.', 'Title is required.'],
  ]) {
    assert.equal(errorMessage(new ApiError(technical, status), 'unused'), plain);
  }
});

test('the messages that are put in plain words are the ones the API really sends', () => {
  const api = (path) => readFileSync(new URL(`../server/src/${path}`, import.meta.url), 'utf8');
  for (const [path, sent] of [
    ['RecipeVault.WebApi/Http/ApiResults.cs', '"Authentication required."'],
    ['RecipeVault.WebApi/Http/ApiResults.cs', '"Internal server error."'],
    ['RecipeVault.WebApi/Http/BoundedBodyReader.cs', '$"Request body is larger than {maxBytes} bytes."'],
    ['RecipeVault.Domain/Recipes/RecipeLink.cs', '$"{field} must be an http(s) URL."'],
    ['RecipeVault.Domain/Recipes/RecipeLink.cs', '$"{field} must be an https URL."'],
    ['RecipeVault.Domain/Recipes/RecipeBuilder.cs', 'input.ImageUrl, "imageUrl"'],
    ['RecipeVault.Domain/Recipes/RecipeBuilder.cs', 'input.SourceUrl, "sourceUrl"'],
  ]) {
    assert.ok(api(path).includes(sent), `${path} no longer sends ${sent}: change inPlainWords in errors.ts too`);
  }
});

test('an answer to a save that cannot be read does not say that nothing was saved', () => {
  const unreadable = new SyntaxError(`Unexpected token '<', "<!DOCTYPE html>" is not valid JSON`);
  const message =
    'The answer from the recipe service could not be read, so this may or may not have been done. Check before trying again.';
  assert.equal(requestErrorMessage(unreadable, 'Could not duplicate recipe'), message);
  // In the open form, checking would mean closing it, and what was typed would be lost.
  const inForm =
    'The answer from the recipe service could not be read, so this recipe may or may not be saved. What you typed is still here. ';
  assert.equal(
    formSaveErrorMessage(unreadable, true),
    `${inForm}Save it again without changes: that cannot make a second copy.`
  );
  assert.equal(formSaveErrorMessage(unreadable, false), `${inForm}Press Save Changes again when you are ready.`);
});

test('in the open form, nothing says to sign out, which would lose what was typed, and nothing counts bytes', () => {
  assert.equal(
    formSaveErrorMessage(new ApiError('Authentication required.', 401), true),
    'Your sign-in could not be renewed. What you typed is still here. Wait a minute, then try again. Signing out would lose it.'
  );
  assert.equal(
    formSaveErrorMessage(new ApiError('Request body is larger than 65536 bytes.', 413), false),
    'This recipe is too large to save. Shorten its text and try again.'
  );
});

test('a photo that was not saved names the button the form has', async () => {
  const change = { kind: 'set', jpeg: new Blob(['x']) };
  const failing = (error) => ({ putPhoto: async () => { throw error; }, deletePhoto: async () => { throw error; } });
  const target = { storageMode: 'cosmos', isCurrent: () => true };
  const refused = new ApiError('Not a JPEG', 400);
  const full = new ApiError('100 at most', 422);
  for (const [isNew, error, asked, message] of [
    [true, refused, change, "Your recipe is saved, but the photo isn't. Press Create Recipe again, or remove the photo. It won't create a duplicate."],
    [false, refused, change, "Your recipe is saved, but the photo isn't. Press Save Changes again, or remove the photo."],
    [true, full, change, "Your recipe is saved, but there's no room for its photo. Remove the photo, then press Create Recipe again. It won't create a duplicate."],
    [false, full, change, "Your recipe is saved, but there's no room for its photo. Remove the photo, then press Save Changes again."],
    [true, refused, { kind: 'remove' }, "Your recipe is saved, but the old photo is still there. Press Create Recipe again. It won't create a duplicate."],
    [false, refused, { kind: 'remove' }, 'Your recipe is saved, but the old photo is still there. Press Save Changes again.'],
  ]) {
    await assert.rejects(savePhotoChange(failing(error), { id: 'r1' }, asked, { ...target, isNew }), { message });
  }
});

test('an import that loses the connection says so, not what the browser says', () => {
  const entry = { position: 0, input: { title: 'Soup' } };
  const failure = { error: new TypeError('Failed to fetch'), chunk: [entry] };
  const text = importMessage({ total: 1, imported: 0, droppedLinks: 0, tooLarge: [], failure });
  assert.ok(text.includes(UNREACHABLE), text);
  assert.ok(!text.includes('Failed to fetch'), text);
});

for (const [name, error, message] of [
  [
    'a blocked Microsoft window',
    Object.assign(new Error('popup_window_error: See https://aka.ms/x for details'), { errorCode: 'popup_window_error' }),
    'Your browser did not open the Microsoft window. Allow pop-ups for this site, then press Sign In / Create Account again.',
  ],
  [
    "any other failure of Microsoft's",
    Object.assign(new Error('state_mismatch: See https://aka.ms/x for details'), { errorCode: 'state_mismatch' }),
    'The Microsoft sign-in did not work. Please try again.',
  ],
  ["the app's own message", new Error('The recipe service is not responding.'), 'The recipe service is not responding.'],
]) {
  test(`on the sign-in card, ${name} is told in plain words`, async () => {
    console.error = noop; // The hook logs the full error, which is right, but not for the test output.
    const signIn = {
      entraConfigured: true,
      signInWithEntra: async () => {
        throw error;
      },
      enterLocalPreview: noop,
      isSignInTimedOut: () => false,
      openDemo: noop,
    };
    render(h(AuthScreen, { storageMode: 'cosmos', signIn, onAuthenticated: noop }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign In / Create Account' }));
    assert.equal((await screen.findByRole('alert')).textContent, message);
  });
}

// Set aside by the owner until the move to PostgreSQL is done. What the question says now: recentlyDeleted.test.mjs.
const NO_WAY_BACK = { skip: 'Set aside on 2027-01-01: a deleted recipe can now be put back for 30 days.' };
test('the question before a recipe is deleted says that there is no way back, to a screen reader too', NO_WAY_BACK, () => {
  const recipe = { id: 'r1', title: 'Soup', servings: 2 };
  render(h(RecipeDetailFooter, { recipe, onEdit: noop, onDelete: async () => {} }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete Recipe' }));
  const question = screen.getByRole('group', { name: 'Delete “Soup”?' });
  assert.equal(document.getElementById(question.getAttribute('aria-describedby')).textContent, 'This cannot be undone.');
});
