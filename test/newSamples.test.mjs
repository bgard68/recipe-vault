// A list kept in this browser (the demo, the local preview) from before the app gained a sample recipe:
// it is given the new one on the next visit, once, and nothing that the user changed or deleted is undone.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { localDeleteAllMyData, localDeleteRecipe, localLoadRecipes } from '../src/api/recipesLocal.ts';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';

const USER = 'demo-user';
const LIST = `recipe-vault.recipes.v3.${USER}`;
const GIVEN = `recipe-vault.samples.v1.${USER}`;
const NEW = 'seed-chicken-spaghetti';
const older = INITIAL_RECIPES.filter((r) => r.id !== NEW).map((r) => ({ ...r, userId: USER }));

const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const store = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const ids = () => localLoadRecipes().map((r) => r.id);
const sorted = (list) => [...list].sort();

beforeEach(() => {
  localStorage.clear();
  setCurrentSession({ userId: USER, provider: 'local-preview', storage: 'browser-local' });
});
afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', realStorage);
  setCurrentSession(null);
});

test('a list from before gets the new sample, saved, and keeps edits, own recipes and deletions', () => {
  const mine = { ...older[0], id: 'recipe-mine', title: 'Mine' };
  const edited = { ...older[1], title: 'Edited' };
  store(LIST, [mine, edited, ...older.slice(2)]); // The first sample was deleted.

  const list = localLoadRecipes();

  assert.deepEqual(sorted(list.map((r) => r.id)), sorted(['recipe-mine', NEW, ...older.slice(1).map((r) => r.id)]));
  assert.equal(list.find((r) => r.id === edited.id).title, 'Edited');
  assert.equal(list.find((r) => r.id === NEW).userId, USER);
  assert.deepEqual(JSON.parse(localStorage.getItem(LIST)).map((r) => r.id), list.map((r) => r.id));
});

for (const [name, start] of [
  ['a list from before', () => store(LIST, older)],
  ['a first visit', () => undefined],
]) {
  test(`${name}: the sample is given once, so deleting it lasts`, () => {
    start();
    assert.equal(ids().filter((id) => id === NEW).length, 1);
    localDeleteRecipe(NEW);
    assert.ok(!ids().includes(NEW));
  });
}

test('a list that got the sample another way does not get it twice', () => {
  store(LIST, INITIAL_RECIPES);
  assert.deepEqual(ids(), INITIAL_RECIPES.map((r) => r.id));
});

test('a list from before whose samples were all deleted stays as it is', () => {
  const mine = { ...older[0], id: 'recipe-mine', title: 'Mine' };
  for (const list of [[], [mine]]) {
    localStorage.clear();
    store(LIST, list);
    assert.deepEqual(ids(), list.map((r) => r.id));
  }
});

test('deleting everything lasts', () => {
  store(LIST, older);
  localDeleteAllMyData(['recipes']);
  assert.deepEqual(ids(), []);
});

for (const junk of ['{not json', '{"a":1}', 'null']) {
  test(`what was written down is read as nothing when it is ${junk}`, () => {
    store(LIST, older);
    localStorage.setItem(GIVEN, junk);
    assert.deepEqual(sorted(ids()), sorted(INITIAL_RECIPES.map((r) => r.id)));
  });
}

test("a full storage leaves the user's own list on screen", () => {
  const stored = JSON.stringify([{ ...older[0], title: 'Edited' }]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (key === LIST ? stored : null),
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    },
  });
  assert.deepEqual(localLoadRecipes().map((r) => r.title), ['Edited']);
});
