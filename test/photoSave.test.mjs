// Saving a recipe with a picture, through the hooks: the recipe first and the picture after it, trying
// again after a failure without a second recipe, versions, conflicts, and copying a recipe with a picture.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { RecipeVersions } from '../src/api/recipeVersions.ts';
import { useRecipeMutations } from '../src/hooks/useRecipeMutations.ts';
import { ApiError, RequestTimeoutError } from '../src/utils/errors.ts';
import { jpegOf } from './support/photos.mjs';

const NEW_NOT_SAVED =
  "Your recipe is saved, but the photo isn't. Press Create Recipe again, or remove the photo. It won't create a duplicate.";
const NOT_SAVED = "Your recipe is saved, but the photo isn't. Press Save Changes again, or remove the photo.";
const NEW_NO_ROOM =
  "Your recipe is saved, but there's no room for its photo. Remove the photo, then press Create Recipe again. It won't create a duplicate.";
const NOT_REMOVED = 'Your recipe is saved, but the old photo is still there. Press Save Changes again.';
const PHOTO = 'aaaaaaaaaaaaaaaa';

const realError = console.error;
beforeEach(() => {
  console.error = () => undefined; // Failures are logged by design.
});
afterEach(() => {
  cleanup();
  console.error = realError;
});

const recipe = (overrides = {}) => ({
  id: 'r1',
  userId: 'u1',
  title: 'Soup',
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  rating: 3,
  favorite: false,
  tags: [],
  ingredients: [],
  steps: [],
  notes: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});
const input = (overrides = {}) => {
  const { id: _id, userId: _u, createdAt: _c, updatedAt: _up, ...rest } = recipe(overrides);
  return rest;
};
const SET = { kind: 'set', jpeg: jpegOf() };

/** For `fail`: the call does its work, but its answer is lost. */
const LOST_ANSWER = Symbol('lost answer');

/**
 * An API that stores the recipes and gives every change the next version. `fail[name]` is a list of what
 * the next calls of that name do instead: an error to throw, LOST_ANSWER, or a function to run first.
 */
function fakeApi(...stored) {
  const recipes = new Map(stored.map((r) => [r.id, r]));
  const calls = [];
  const fail = {};
  let version = 1;
  let ids = 0;
  const store = (r) => {
    recipes.set(r.id, r);
    version += 1;
    return { recipe: r, etag: `"v${version}"` };
  };
  const call = (name, work) => async (...args) => {
    calls.push(name);
    const next = fail[name]?.shift();
    if (next instanceof Error) throw next;
    if (next === LOST_ANSWER) {
      work(...args);
      throw new RequestTimeoutError(30_000, null);
    }
    await next?.();
    return work(...args);
  };
  const stands = (id) => {
    if (!recipes.has(id)) throw new ApiError('Recipe not found.', 404);
    return recipes.get(id);
  };
  return {
    calls,
    fail,
    recipes,
    sent: [],
    api: {
      createRecipe: call('create', (given, _mode, getKey) => {
        getKey();
        return store(recipe({ ...given, id: `new-${(ids += 1)}` }));
      }),
      updateRecipe: call('update', (id, given, _seen, _mode, ifMatch) => {
        const before = stands(id);
        if (ifMatch && ifMatch !== `"v${version}"`) throw new ApiError('Changed.', 412, { etag: `"v${version}"` });
        return store({ ...before, ...given });
      }),
      getRecipe: call('get', (id) => ({ recipe: stands(id), etag: `"v${version}"` })),
      putPhoto: call('putPhoto', (id) => store({ ...stands(id), photo: PHOTO })),
      deletePhoto: call('deletePhoto', (id) => store({ ...stands(id), photo: undefined })),
      getPhoto: call('getPhoto', () => jpegOf(9)),
    },
  };
}

function setup(fake, { selected = null } = {}) {
  const toasts = [];
  const versions = new RecipeVersions();
  let session = 1;
  let closed = 0;
  const { result } = renderHook(() => {
    const [recipes, setRecipes] = useState([...fake.recipes.values()]);
    const [selectedRecipe, setSelectedRecipe] = useState(selected);
    const mutations = useRecipeMutations({
      storageMode: 'cosmos',
      captureSession: () => {
        const mine = session;
        return () => mine === session;
      },
      notify: (m) => toasts.push(m),
      recipes,
      setRecipes,
      setSelectedRecipe,
      selectedRecipe,
      versions,
      api: fake.api,
      confirm: () => true,
    });
    return { recipes, selectedRecipe, mutations };
  });
  const save = (given, editing, photo) =>
    act(async () => {
      try {
        await result.current.mutations.handleSave(given, editing, () => (closed += 1), photo);
        return null;
      } catch (err) {
        return err;
      }
    });
  return {
    result,
    toasts,
    versions,
    save,
    closed: () => closed,
    changeSession: () => (session += 1),
    ids: () => result.current.recipes.map((r) => r.id),
  };
}

test('a new recipe is saved first and its picture after it, and the list has both', async () => {
  const fake = fakeApi();
  const view = setup(fake);
  assert.equal(await view.save(input(), null, SET), null);
  assert.deepEqual(fake.calls, ['create', 'putPhoto']);
  assert.equal(view.result.current.recipes[0].photo, PHOTO);
  assert.equal(view.versions.get('new-1'), '"v3"', 'the next save would be refused: the picture made a new version');
  assert.equal(view.closed(), 1);
  assert.deepEqual(view.toasts, ['Recipe saved']);
});

test('an unchanged picture is not sent', async () => {
  const fake = fakeApi(recipe({ photo: PHOTO }));
  const view = setup(fake);
  await view.save(input({ title: 'New' }), recipe({ photo: PHOTO }), null);
  assert.deepEqual(fake.calls, ['update']);
  assert.equal(view.result.current.recipes[0].photo, PHOTO);
});

test('a removed picture is removed after the edit was saved', async () => {
  const fake = fakeApi(recipe({ photo: PHOTO }));
  const view = setup(fake);
  await view.save(input(), recipe({ photo: PHOTO }), { kind: 'remove' });
  assert.deepEqual(fake.calls, ['update', 'deletePhoto']);
  assert.equal(view.result.current.recipes[0].photo, undefined);
});

for (const [name, error, message] of [
  ['the connection drops', new TypeError('Failed to fetch'), NEW_NOT_SAVED],
  ['the service is busy', new ApiError('Too many', 429), NEW_NOT_SAVED],
  ['it is the 101st', new ApiError('100 at most', 422), NEW_NO_ROOM],
]) {
  test(`a new recipe whose picture fails because ${name} is not saved twice by trying again`, async () => {
    const fake = fakeApi();
    fake.fail.putPhoto = [error];
    const view = setup(fake);
    const failure = await view.save(input(), null, SET);
    assert.equal(failure.message, message);
    assert.equal(view.closed(), 0, 'the form closed, and the picture is lost');
    assert.deepEqual(view.ids(), ['new-1'], 'the recipe is saved, so it is listed');
    assert.equal(await view.save(input(), null, SET), null);
    // An answer that leaves it open whether the picture was saved is followed by a look at the recipe.
    const looks = error.status === 422 ? [] : ['get'];
    assert.deepEqual(fake.calls, ['create', 'putPhoto', ...looks, 'putPhoto']);
    assert.deepEqual(view.ids(), ['new-1']);
    assert.equal(view.closed(), 1);
    assert.deepEqual(view.toasts, ['Recipe saved']);
  });
}

test('a picture that could not be removed is said to be still there, and trying again only removes it', async () => {
  const fake = fakeApi(recipe({ photo: PHOTO }));
  fake.fail.deletePhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  const editing = recipe({ photo: PHOTO });
  const failure = await view.save(input(), editing, { kind: 'remove' });
  assert.equal(failure.message, NOT_REMOVED);
  assert.equal(await view.save(input(), editing, { kind: 'remove' }), null);
  assert.deepEqual(fake.calls, ['update', 'deletePhoto', 'get', 'deletePhoto']);
});

for (const [name, before, change, after] of [
  ['saved', undefined, SET, PHOTO],
  ['removed', PHOTO, { kind: 'remove' }, undefined],
]) {
  test(`a picture that was ${name} although the answer was lost is no failure`, async () => {
    const fake = fakeApi(recipe({ photo: before }));
    fake.fail.putPhoto = [LOST_ANSWER];
    fake.fail.deletePhoto = [LOST_ANSWER];
    const view = setup(fake);
    assert.equal(await view.save(input(), recipe({ photo: before }), change), null);
    assert.equal(view.closed(), 1);
    assert.equal(view.result.current.recipes[0].photo, after);
    assert.equal(view.versions.get('r1'), '"v3"', 'the next edit would be refused as a change made elsewhere');
  });
}

test('after a lost answer that nothing could clear up, changed text is no conflict with our own picture', async () => {
  const fake = fakeApi(recipe());
  fake.fail.putPhoto = [LOST_ANSWER];
  fake.fail.get = [new TypeError('Failed to fetch')];
  const view = setup(fake);
  view.versions.set('r1', '"v1"');
  assert.equal((await view.save(input({ title: 'One' }), recipe(), SET)).message, NOT_SAVED);
  assert.equal(await view.save(input({ title: 'Two' }), recipe(), { kind: 'remove' }), null);
  assert.equal(view.result.current.mutations.conflict, null);
  assert.equal(fake.recipes.get('r1').title, 'Two');
  assert.equal(fake.recipes.get('r1').photo, undefined, 'the picture is back at the next refresh');
});

test('an edit made elsewhere after a lost answer is still a conflict', async () => {
  const fake = fakeApi(recipe());
  fake.fail.putPhoto = [LOST_ANSWER];
  fake.fail.get = [new TypeError('Failed to fetch')];
  const view = setup(fake);
  view.versions.set('r1', '"v1"');
  await view.save(input({ title: 'One' }), recipe(), SET);
  await fake.api.updateRecipe('r1', { title: 'Theirs' });
  await view.save(input({ title: 'Two' }), recipe(), SET);
  assert.ok(view.result.current.mutations.conflict, 'their edit was overwritten');
  assert.equal(fake.recipes.get('r1').title, 'Theirs');
});

/** What the card's heart does, for the recipe as the list has it. */
const favorite = (view, id) =>
  act(async () => {
    const { recipes, mutations } = view.result.current;
    await mutations.handleToggleFavorite(recipes.find((r) => r.id === id));
  });

test('once the form is closed after a lost answer, a favorite is not refused as changed elsewhere', async () => {
  const fake = fakeApi(recipe());
  fake.fail.putPhoto = [LOST_ANSWER];
  fake.fail.get = [new TypeError('Failed to fetch')];
  const view = setup(fake);
  view.versions.set('r1', '"v1"');
  await view.save(input(), recipe(), SET);
  act(() => view.result.current.mutations.startEditing(null));
  await favorite(view, 'r1');
  assert.equal(fake.recipes.get('r1').favorite, true);
  assert.deepEqual(view.toasts, ['Recipe updated']);
});

test('a sign-out during a lost answer does not read the recipe as the next user', async () => {
  const fake = fakeApi(recipe());
  const view = setup(fake);
  fake.fail.putPhoto = [
    () => {
      view.changeSession();
      throw new TypeError('Failed to fetch');
    },
  ];
  await view.save(input(), recipe(), SET);
  assert.deepEqual(fake.calls, ['update', 'putPhoto']);
});

test('a new recipe that is changed after its picture failed is updated, not created again', async () => {
  const fake = fakeApi();
  fake.fail.putPhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  await view.save(input(), null, SET);
  assert.equal(await view.save(input({ title: 'Better soup' }), null, SET), null);
  assert.deepEqual(fake.calls, ['create', 'putPhoto', 'get', 'get', 'update', 'putPhoto']);
  assert.deepEqual([...fake.recipes.values()].map((r) => r.title), ['Better soup']);
});

test('without the picture after all, trying again closes the form and sends nothing', async () => {
  const fake = fakeApi();
  fake.fail.putPhoto = [new ApiError('No room', 422)];
  const view = setup(fake);
  await view.save(input(), null, SET);
  assert.equal(await view.save(input(), null, null), null);
  assert.deepEqual(fake.calls, ['create', 'putPhoto']);
  assert.equal(view.closed(), 1);
});

test('an edit whose picture failed goes on from its own version', async () => {
  const fake = fakeApi(recipe());
  fake.fail.putPhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  view.versions.set('r1', '"v1"');
  act(() => view.result.current.mutations.startEditing(recipe()));
  await view.save(input({ title: 'One' }), recipe(), SET);
  assert.equal(await view.save(input({ title: 'Two' }), recipe(), SET), null);
  assert.equal(view.result.current.mutations.conflict, null, 'our own save was taken for somebody else’s');
  assert.equal(fake.recipes.get('r1').title, 'Two');
});

test('the next form starts afresh after one was closed without its picture', async () => {
  const fake = fakeApi();
  fake.fail.putPhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  act(() => view.result.current.mutations.startEditing(null));
  await view.save(input(), null, SET);
  act(() => view.result.current.mutations.startEditing(null));
  await view.save(input(), null, null);
  assert.deepEqual(fake.calls, ['create', 'putPhoto', 'get', 'create']);
});

test('the window of an edited recipe opens only when the picture is saved too', async () => {
  const fake = fakeApi(recipe());
  let during;
  const view = setup(fake);
  fake.fail.putPhoto = [() => (during = view.result.current.selectedRecipe)];
  await view.save(input(), recipe(), SET);
  assert.equal(during, null);
  assert.equal(view.result.current.selectedRecipe.photo, PHOTO);
});

test('a conflict asks first, and keeping the changes keeps the picture', async () => {
  const fake = fakeApi(recipe());
  const view = setup(fake);
  view.versions.set('r1', '"old"');
  assert.equal(await view.save(input({ title: 'Mine' }), recipe(), SET), null);
  assert.deepEqual(fake.calls, ['update'], 'the picture was sent although the user has not decided');
  await act(() => view.result.current.mutations.keepMyChanges());
  assert.equal(fake.calls.at(-1), 'putPhoto');
  assert.equal(view.result.current.recipes[0].photo, PHOTO);
  assert.equal(view.result.current.recipes[0].title, 'Mine');
  assert.equal(view.closed(), 1);
});

test('after a conflict, a new recipe is still named by its own button', async () => {
  const fake = fakeApi();
  const t = setup(fake);
  const down = () => new ApiError('Bad photo.', 400);
  fake.fail.putPhoto = [down(), down()];
  assert.equal((await t.save(input(), null, SET))?.message, NEW_NOT_SAVED);
  // Somebody else edits it meanwhile, on another device.
  await fake.api.updateRecipe('new-1', { title: 'Theirs' }, null, 'cosmos');
  await t.save(input({ title: 'Mine' }), null, SET);
  await act(async () => t.result.current.mutations.keepMyChanges());
  assert.equal(fake.recipes.get('new-1').title, 'Mine');
  assert.equal(t.toasts.at(-1), NEW_NOT_SAVED);
  // With its picture it closes the form, and no window opens, as for every other new recipe.
  assert.equal(await t.save(input({ title: 'Mine' }), null, SET), null);
  assert.equal(t.closed(), 1);
  assert.equal(t.result.current.selectedRecipe, null);
});

for (const [name, editing] of [['a new recipe', null], ['an edit', recipe()]]) {
  test(`after a kept conflict and a lost answer, removing the picture removes the stored one too: ${name}`, async () => {
    const fake = fakeApi(...(editing ? [editing] : []));
    const t = setup(fake);
    if (editing) {
      t.versions.set('r1', '"old"');
    } else {
      fake.fail.putPhoto = [new ApiError('Bad photo.', 400)];
      await t.save(input(), null, SET);
      await fake.api.updateRecipe('new-1', { title: 'Theirs' }, null, 'cosmos');
    }
    await t.save(input({ title: 'Mine' }), editing, SET);
    assert.ok(t.result.current.mutations.conflict);
    // Stored, but neither the answer nor the recipe read after it arrives.
    fake.fail.putPhoto = [LOST_ANSWER];
    fake.fail.get = [new RequestTimeoutError(30_000, null)];
    await act(async () => t.result.current.mutations.keepMyChanges());
    const [stored] = fake.recipes.keys();
    assert.equal(fake.recipes.get(stored).photo, PHOTO);
    assert.equal(t.closed(), 0);
    // The form was not told that the picture may be stored, so it says there is nothing to change.
    assert.equal(await t.save(input({ title: 'Mine' }), editing, null), null);
    assert.equal(fake.recipes.get(stored).photo, undefined);
    assert.equal(t.closed(), 1);
  });
}

test('taking their version opens the recipe as it is saved now', async () => {
  const fake = fakeApi(recipe({ title: 'Theirs' }));
  const t = setup(fake);
  t.versions.set('r1', '"old"');
  await t.save(input({ title: 'Mine' }), recipe(), null);
  await act(() => t.result.current.mutations.loadTheirVersion());
  assert.equal(t.closed(), 1);
  assert.equal(t.result.current.selectedRecipe?.title, 'Theirs');
});

test('taking their version drops the picture', async () => {
  const fake = fakeApi(recipe());
  const view = setup(fake);
  view.versions.set('r1', '"old"');
  await view.save(input({ title: 'Mine' }), recipe(), SET);
  await act(() => view.result.current.mutations.loadTheirVersion());
  assert.ok(!fake.calls.includes('putPhoto'));
});

test('a recipe deleted elsewhere before its picture came is created again by the next try', async () => {
  const fake = fakeApi();
  fake.fail.putPhoto = [() => fake.recipes.clear()];
  const view = setup(fake);
  const failure = await view.save(input(), null, SET);
  assert.equal(failure.status, 404);
  assert.equal(await view.save(input(), null, SET), null);
  assert.deepEqual(fake.calls, ['create', 'putPhoto', 'create', 'putPhoto']);
});

test('a sign-out between the recipe and the picture sends no picture', async () => {
  const fake = fakeApi();
  const view = setup(fake);
  fake.fail.create = [() => view.changeSession()];
  await view.save(input(), null, SET);
  assert.deepEqual(fake.calls, ['create']);
  assert.equal(view.closed(), 0);
});

test('a sign-out while the picture is sent changes nothing on the next person’s screen', async () => {
  const fake = fakeApi(recipe());
  const view = setup(fake);
  fake.fail.putPhoto = [() => view.changeSession()];
  await view.save(input(), recipe(), SET);
  assert.equal(view.result.current.recipes[0].photo, undefined);
  assert.equal(view.result.current.selectedRecipe, null);
  assert.equal(view.closed(), 0);
});

// ---- Duplicate ----

const ORIGINAL = recipe({ photo: PHOTO });
const duplicate = (view) => act(() => view.result.current.mutations.handleDuplicate(ORIGINAL));

test('a copy has the picture too, and the version that came with it', async () => {
  const fake = fakeApi(ORIGINAL);
  const view = setup(fake);
  await duplicate(view);
  assert.deepEqual(fake.calls, ['create', 'getPhoto', 'putPhoto']);
  assert.equal(view.result.current.recipes[0].photo, PHOTO);
  assert.equal(view.versions.get('new-1'), '"v3"');
  assert.deepEqual(view.toasts, ['Copy saved as "Soup (Copy)".']);
});

test('a copy without its picture says so, and duplicating again adds only the picture', async () => {
  const fake = fakeApi(ORIGINAL);
  fake.fail.putPhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  await duplicate(view);
  assert.match(view.toasts[0], /^Copy saved as "Soup \(Copy\)"\. Its photo could not be copied\. Duplicate the recipe again/);
  await duplicate(view);
  assert.equal(fake.calls.filter((name) => name === 'create').length, 1);
  assert.deepEqual(view.ids(), ['new-1', 'r1']);
  assert.equal(view.result.current.recipes[0].photo, PHOTO);
  assert.equal(view.toasts[1], 'The photo was added to "Soup (Copy)".');
  await duplicate(view);
  assert.equal(fake.calls.filter((name) => name === 'create').length, 2, 'a third time is a new copy');
});

for (const [status, reason] of [
  [422, "there's no room for another photo."],
  [415, 'the recipe service did not accept it.'],
  [413, 'the recipe service did not accept it.'],
  [400, 'the recipe service did not accept it.'],
]) {
  test(`a picture refused with a ${status} is not tried again: the copy stands, and the next one is new`, async () => {
    const fake = fakeApi(ORIGINAL);
    fake.fail.putPhoto = [new ApiError('No', status), new ApiError('No', status)];
    const view = setup(fake);
    await duplicate(view);
    assert.ok(view.toasts[0].endsWith(`Its photo was not copied, because ${reason}`), view.toasts[0]);
    await duplicate(view);
    assert.deepEqual(view.ids(), ['new-2', 'new-1', 'r1']);
  });
}

test('a picture that is refused at the second try does not stand in the way of a new copy either', async () => {
  const fake = fakeApi(ORIGINAL);
  fake.fail.putPhoto = [new ApiError('Busy', 503), new ApiError('No room', 422)];
  const view = setup(fake);
  await duplicate(view);
  await duplicate(view);
  assert.match(view.toasts[1], /no room for another photo/);
  await duplicate(view);
  assert.deepEqual(view.ids(), ['new-2', 'new-1', 'r1']);
});

test('a copy that got its picture although the answer was lost has both, and its version', async () => {
  const fake = fakeApi(ORIGINAL);
  fake.fail.putPhoto = [LOST_ANSWER];
  const view = setup(fake);
  await duplicate(view);
  assert.deepEqual(view.toasts, ['Copy saved as "Soup (Copy)".']);
  assert.equal(view.result.current.recipes[0].photo, PHOTO);
  assert.equal(view.versions.get('new-1'), '"v3"');
});

for (const [when, earlier] of [
  ['the first try', []],
  ['a second try', [new ApiError('Busy', 503)]],
]) {
  test(`a favorite on a copy whose picture's answer was lost at ${when} is not refused as changed elsewhere`, async () => {
    const fake = fakeApi(ORIGINAL);
    fake.fail.putPhoto = [...earlier, LOST_ANSWER];
    fake.fail.get = [...earlier.map(() => undefined), new TypeError('Failed to fetch')];
    const view = setup(fake);
    for (let tries = 0; tries <= earlier.length; tries += 1) await duplicate(view);
    assert.equal(fake.recipes.get('new-1').photo, PHOTO, 'the test needs a picture that was saved');
    await favorite(view, 'new-1');
    assert.equal(fake.recipes.get('new-1').favorite, true);
  });
}

test('a copy whose original could not be read keeps its version', async () => {
  const fake = fakeApi(ORIGINAL);
  fake.fail.getPhoto = [new TypeError('Failed to fetch')];
  const view = setup(fake);
  await duplicate(view);
  assert.equal(view.versions.get('new-1'), '"v2"', 'a change made elsewhere would be overwritten');
});

test('a copy deleted before its picture was tried again is made anew', async () => {
  const fake = fakeApi(ORIGINAL);
  fake.fail.putPhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  await duplicate(view);
  fake.recipes.delete('new-1');
  await duplicate(view);
  assert.ok(fake.recipes.get('new-2')?.photo);
});

test('a picture the user gave the copy meanwhile is not replaced', async () => {
  const fake = fakeApi(ORIGINAL);
  fake.fail.putPhoto = [new ApiError('Busy', 503)];
  const view = setup(fake);
  await duplicate(view);
  await view.save(input({ title: 'Soup (Copy)' }), fake.recipes.get('new-1'), SET);
  const before = fake.calls.length;
  await duplicate(view);
  assert.deepEqual(fake.calls.slice(before), ['create', 'getPhoto', 'putPhoto']);
});

test('a sign-out while the picture is read does not send it as the next user', async () => {
  const fake = fakeApi(ORIGINAL);
  const view = setup(fake);
  fake.fail.getPhoto = [() => view.changeSession()];
  await duplicate(view);
  assert.ok(!fake.calls.includes('putPhoto'));
  assert.deepEqual(view.toasts, []);
});
