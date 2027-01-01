// The app's recipes that the owner replaced by their own, or turned off, in the demo's list, in the browser's
// real storage. Above all: nothing that the visitor changed or deleted is undone, whatever the owner does.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { deleteLocalForUndo, undoLocalDelete } from '../src/api/deletedLocal.ts';
import { showStoredCopies } from '../src/api/publicCopies.ts';
import {
  forgetPublicRecipesForTests,
  getPublicDemo,
  publicPhotoOf,
  publicRecipesReadAt,
  reloadPublicRecipes,
} from '../src/api/publicRecipesStore.ts';
import {
  localDeleteAllMyData,
  localDeleteRecipe,
  localFollowPublicRecipes,
  localGetRecipe,
  localHasRecipe,
  localImportRecipes,
  localLoadRecipes,
  localRestoreSampleRecipes,
  localSetPhoto,
  localUpdateRecipe,
} from '../src/api/recipesLocal.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { SAMPLE_PHOTOS } from '../src/data/samplePhotos.ts';

const LIST = 'recipe-vault.recipes.v3.demo-user';
const GIVEN = 'recipe-vault.public.v1.demo-user';
const SAMPLES = 'recipe-vault.samples.v1.demo-user';
const [SAMPLE, OTHER, THIRD] = DEMO_RECIPES;
const S = SAMPLE.id;
const P = 'seed-pub-aaaaaaaaaaaaaaaa';
const Q = 'seed-pub-bbbbbbbbbbbbbbbb';
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const realFetch = globalThis.fetch;

const offer = (id, more) => ({
  id,
  inDemo: true,
  title: `Mine ${id.at(-1)}`,
  description: '',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 1,
  cookTime: 2,
  servings: 4,
  tags: [],
  ingredients: [{ id: 'ing-1', amount: '1', unit: 'cup', item: 'Beans' }],
  steps: ['Cook'],
  notes: '',
  ...more,
});
const standIn = (id = P, more = {}) => offer(id, { replaces: S, ...more });
const demo = (recipes = [], hidden = []) => ({ recipes, hidden });
/** When a list was read: each later than the last, and none later than now. */
let reads = 0;
const follow = ({ recipes, hidden }, scope) => localFollowPublicRecipes(recipes, ++reads, scope, hidden);
const again = ({ recipes, hidden }, scope) => localFollowPublicRecipes(recipes, reads, scope, hidden);
const get = (id) => localGetRecipe(id).recipe;
const edit = (id, input) => localUpdateRecipe(id, input, get(id));
/** Which of the app's recipe and its stand-ins are in the list. */
const shown = () => [S, P, Q].filter(localHasRecipe);
const opinionOn = (id) => [get(id).rating, get(id).favorite];
/** The owner's answer, read by the page as it is from the API. */
const publish = async (body) => {
  globalThis.fetch = async () => new Response(JSON.stringify(body));
  await reloadPublicRecipes();
};

beforeEach(() => {
  localStorage.clear();
  forgetPublicRecipesForTests();
  setCurrentSession({ userId: 'demo-user', provider: 'local-preview', storage: 'browser-local' });
  localLoadRecipes();
});
afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', realStorage);
  globalThis.fetch = realFetch;
  setCurrentSession(null);
});

test('every recipe of the app is known as unchanged once it was stored and read again', () => {
  follow(demo([], DEMO_RECIPES.map(({ id }) => id)));
  assert.deepEqual(localLoadRecipes(), []);
});

test('a stand-in takes the place of an unchanged recipe, with its rating and favorite, and gives them back', () => {
  edit(S, { rating: 2, favorite: true });
  follow(demo([standIn()]));
  assert.deepEqual(shown(), [P]);
  assert.deepEqual(opinionOn(P), [2, true]);
  assert.equal('replaces' in JSON.parse(localStorage.getItem(LIST)).find(({ id }) => id === P), false);

  edit(P, { rating: 5, favorite: false });
  follow(demo([standIn(P, { steps: ['Cook longer'] })]));
  assert.deepEqual([get(P).steps, ...opinionOn(P)], [['Cook longer'], 5, false]);
  follow(demo());
  assert.deepEqual(shown(), [S]);
  assert.deepEqual(opinionOn(S), [5, false]);
  assert.deepEqual(get(S).steps, SAMPLE.steps);
  assert.equal(localLoadRecipes().length, DEMO_RECIPES.length);
});

test('one that is turned off goes, and has its rating when it is turned on or replaced', () => {
  edit(S, { rating: 3, favorite: true });
  follow(demo([], [S]));
  assert.deepEqual(shown(), []);
  follow(demo());
  assert.deepEqual(opinionOn(S), [3, true]);
  follow(demo([], [S]));
  follow(demo([standIn()]));
  assert.deepEqual([shown(), opinionOn(P)], [[P], [3, true]]);
  edit(P, { rating: 4 });
  follow(demo([], [S]));
  assert.deepEqual(shown(), []);
  follow(demo([standIn(Q)]));
  assert.deepEqual([shown(), opinionOn(Q)], [[Q], [4, true]]);
});

test('another recipe of the owner that takes the place has what the visitor said about the first', () => {
  follow(demo([standIn(P)]));
  edit(P, { rating: 1, favorite: true });
  follow(demo([offer(P), standIn(Q)]));
  assert.deepEqual(shown(), [P, Q], 'the first is an ordinary public recipe now');
  assert.deepEqual(opinionOn(Q), [1, true]);
});

test('a public recipe that was in the list already keeps its own rating when it takes the place', () => {
  edit(S, { rating: 2, favorite: true });
  follow(demo([offer(P)]));
  edit(P, { rating: 4 });
  follow(demo([standIn(P)]));
  assert.deepEqual([shown(), opinionOn(P)], [[P], [4, true]]);
});

for (const [name, change] of [
  ['notes', () => edit(S, { notes: 'Mine' })],
  ['ingredients', () => edit(S, { ingredients: [] })],
  ['picture', () => localSetPhoto(S, 'dddddddddddddddd')],
]) {
  test(`a recipe of the app whose ${name} the visitor changed stays, and the stand-in comes beside it`, () => {
    change();
    const mine = get(S);
    follow(demo([], [S]));
    follow(demo([standIn()]));
    assert.deepEqual(shown(), [S, P]);
    follow(demo());
    assert.deepEqual(shown(), [S]);
    assert.deepEqual(get(S), mine);
  });
}

test('a dish the visitor deleted comes back in no form', () => {
  localDeleteRecipe(S);
  for (const state of [demo([standIn()]), demo([], [S]), demo([standIn(Q)]), demo()]) {
    follow(state);
    assert.deepEqual(shown(), []);
  }
});

test('a stand-in the visitor deleted does not bring the recipe of the app back, nor another stand-in', () => {
  follow(demo([standIn()]));
  localDeleteRecipe(P);
  for (const state of [demo([standIn()]), demo([standIn(Q)]), demo([], [S]), demo()]) {
    follow(state);
    assert.deepEqual(shown(), []);
  }
});

test('a stand-in the visitor changed stays theirs when the recipe of the app comes back', () => {
  follow(demo([standIn()]));
  edit(P, { notes: 'Mine' });
  const mine = get(P);
  follow(demo());
  assert.deepEqual(shown(), [S, P]);
  assert.deepEqual(get(P), mine);
});

test('a visitor who deleted the public recipe and kept the one of the app still has it once they are linked', () => {
  follow(demo([offer(P)]));
  localDeleteRecipe(P);
  follow(demo([standIn()]));
  assert.deepEqual(shown(), [S]);
});

test('Undo of a deleted stand-in or recipe of the app goes on as if nothing had been deleted', async () => {
  follow(demo([standIn()]));
  edit(P, { rating: 4 });
  const deleted = await deleteLocalForUndo(P);
  follow(demo([standIn()]));
  await undoLocalDelete(deleted);
  follow(demo([standIn(P, { title: 'Newer' })]));
  assert.deepEqual([get(P).title, get(P).rating], ['Newer', 4]);
  follow(demo());
  assert.deepEqual([shown(), opinionOn(S)[0]], [[S], 4]);

  const sample = await deleteLocalForUndo(S);
  follow(demo([standIn(Q)]));
  await undoLocalDelete(sample);
  follow(demo([standIn(Q)]));
  assert.deepEqual([shown(), opinionOn(S)[0]], [[S], 4], 'what was put back does not vanish');
});

for (const held of [S, P]) {
  test(`nothing changes around ${held === S ? 'a recipe of the app' : 'a stand-in'} while it is open`, () => {
    const [first, second] = held === S ? [demo(), demo([standIn()])] : [demo([standIn()]), demo()];
    follow(first);
    follow(second, { heldId: held });
    assert.deepEqual(shown(), [held]);
    edit(held, { rating: 5 });
    again(second, { onlyId: held });
    const other = held === S ? P : S;
    assert.deepEqual([shown(), opinionOn(other)[0]], [[other], 5]);
  });
}

test('one that is open under its old id is not taken either', () => {
  const old = S.replace('seed-', 'demo-');
  localStorage.setItem(LIST, JSON.stringify(localLoadRecipes().map((r) => (r.id === S ? { ...r, id: old } : r))));
  follow(demo([standIn()]), { heldId: old });
  assert.equal(localHasRecipe(old), true);
  again(demo([standIn()]), { onlyId: old });
  assert.deepEqual([localHasRecipe(old), ...shown()], [false, P]);
});

test('an older list does not undo what another tab has stored from a later one', () => {
  const older = ++reads;
  follow(demo([standIn()], [OTHER.id]));
  const stored = localStorage.getItem(LIST);
  localFollowPublicRecipes([], older, undefined, []);
  assert.equal(localStorage.getItem(LIST), stored);
});

test('a second tab that reads the same list changes nothing', () => {
  const state = demo([standIn()], [OTHER.id]);
  follow(state);
  const list = localLoadRecipes();
  const { taken } = JSON.parse(localStorage.getItem(GIVEN));
  again(state);
  follow(state);
  assert.deepEqual(localLoadRecipes(), list);
  assert.deepEqual(JSON.parse(localStorage.getItem(GIVEN)).taken, taken);
});

for (const full of [LIST, GIVEN]) {
  test(`with no room for ${full === LIST ? 'the list' : 'the record'}, neither is changed`, () => {
    edit(S, { rating: 5 });
    follow(demo([offer(Q)]));
    const before = [localStorage.getItem(LIST), localStorage.getItem(GIVEN)];
    const real = localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => real.getItem(key),
        removeItem: (key) => real.removeItem(key),
        setItem: (key, value) => {
          if (key === full) throw new DOMException('full', 'QuotaExceededError');
          real.setItem(key, value);
        },
      },
    });
    assert.equal(follow(demo([offer(Q), standIn()], [OTHER.id])), null);
    Object.defineProperty(globalThis, 'localStorage', realStorage);
    assert.deepEqual([localStorage.getItem(LIST), localStorage.getItem(GIVEN)], before);
    follow(demo([offer(Q), standIn()], [OTHER.id]));
    assert.deepEqual([shown(), opinionOn(P)[0]], [[P, Q], 5]);
  });
}

test('a record from before this was written down is read, and its copies still follow', () => {
  follow(demo([offer(P)]));
  const { taken: _new, ...older } = JSON.parse(localStorage.getItem(GIVEN));
  localStorage.setItem(GIVEN, JSON.stringify(older));
  follow(demo([standIn(P, { title: 'Newer' })]));
  assert.deepEqual([shown(), get(P).title], [[P], 'Newer']);
});

test('a damaged record of what was taken does no harm', () => {
  const taken = `{"__proto__":{"rating":5,"favorite":true},"constructor":{"rating":1},"${S}":{"rating":"5"},"${OTHER.id}":7}`;
  localStorage.setItem(GIVEN, `{"readAt":0,"given":{},"taken":${taken}}`);
  const before = localLoadRecipes();
  follow(demo());
  assert.deepEqual(localLoadRecipes(), before);
  assert.equal({}.rating, undefined);
});

test('restoring leaves out what the owner replaced or turned off, and brings each back in its turn', async () => {
  localDeleteRecipe(S);
  localDeleteRecipe(OTHER.id);
  const now = () => {
    const { recipes, hidden } = getPublicDemo();
    localFollowPublicRecipes(recipes, publicRecipesReadAt(), undefined, hidden);
  };
  await publish(demo([standIn()], [OTHER.id]));
  now();
  assert.deepEqual(shown(), []);
  const { recipes } = localRestoreSampleRecipes('missing');
  assert.deepEqual(recipes.map(({ id }) => id), [P]);
  localRestoreSampleRecipes('reset');
  assert.deepEqual([shown(), localHasRecipe(OTHER.id)], [[P], false]);
  await publish(demo());
  now();
  assert.deepEqual([shown(), localHasRecipe(OTHER.id)], [[S], true]);
  assert.equal(localLoadRecipes().length, DEMO_RECIPES.length);
});

test('restoring before the public list is known does not double what has a stand-in', () => {
  follow(demo([standIn()], [OTHER.id]));
  localDeleteRecipe(THIRD.id);
  assert.deepEqual(localRestoreSampleRecipes('missing').recipes.map(({ id }) => id), [THIRD.id]);
  follow(demo());
  assert.deepEqual([shown(), localHasRecipe(OTHER.id)], [[S], true]);
});

test('after everything was deleted, nothing that was taken comes back', () => {
  follow(demo([standIn()], [OTHER.id]));
  localDeleteAllMyData(['recipes']);
  localImportRecipes([{ title: 'Own' }]);
  follow(demo([offer(Q)]));
  assert.deepEqual(localLoadRecipes().map(({ title }) => title), ['Own']);
});

test('a list that only the owner emptied still gets what is new, and its recipes back', () => {
  const all = DEMO_RECIPES.map(({ id }) => id);
  follow(demo([], all));
  // As if the app had gained a recipe since.
  localStorage.setItem(SAMPLES, JSON.stringify(all.filter((id) => id !== S)));
  const record = JSON.parse(localStorage.getItem(GIVEN));
  delete record.taken[S];
  localStorage.setItem(GIVEN, JSON.stringify(record));
  assert.deepEqual(shown(), [S]);
  follow(demo([offer(Q)], all));
  assert.deepEqual(localLoadRecipes().map(({ id }) => id), [Q]);
  follow(demo());
  assert.equal(localLoadRecipes().length, all.length);
});

test('the list on screen loses what was taken and gets what came back, and nothing else of another tab', () => {
  localImportRecipes([{ title: 'Own' }]);
  const before = localLoadRecipes();
  const stored = follow(demo([standIn()]));
  const screen = showStoredCopies(before, stored);
  assert.deepEqual(screen.map(({ id }) => id).sort(), stored.map(({ id }) => id).sort());
  localDeleteRecipe(stored.find(({ title }) => title === 'Own').id);
  edit(OTHER.id, { notes: 'In another tab' });
  const after = showStoredCopies(screen, follow(demo()));
  assert.ok(after.some(({ id }) => id === S));
  assert.ok(after.some(({ title }) => title === 'Own'));
  assert.equal(after.find(({ id }) => id === OTHER.id).notes, OTHER.notes);
  assert.equal(showStoredCopies(after, localLoadRecipes()), after);
});

test('a stand-in with the photo of the app shows its file, until it is renamed', async () => {
  const withPhoto = DEMO_RECIPES.find(({ id }) => SAMPLE_PHOTOS[id]);
  await publish(demo([offer(P, { replaces: withPhoto.id, appPhoto: true }), offer(Q, { appPhoto: true })]));
  assert.equal(publicPhotoOf(P, 'Mine a'), SAMPLE_PHOTOS[withPhoto.id]);
  assert.equal(publicPhotoOf(P, 'Other'), undefined);
  assert.equal(publicPhotoOf(Q, 'Mine b'), undefined);
});

/** The same numbers for the same seed, so a failure can be repeated. */
function randomFrom(seed) {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

test('whatever owner and visitor do, in any order, the visitor loses nothing and gets nothing back', async () => {
  const SEEDS = 120;
  const STEPS = 30;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const random = randomFrom(seed);
    const log = [];
    localStorage.clear();
    localLoadRecipes();
    const dishes = DEMO_RECIPES.slice(0, 4).map((sample, i) => ({
      sample,
      publicId: `seed-pub-${String(i).repeat(16)}`,
      owner: 'app',
      version: 1,
      deleted: false,
      // Once the visitor changed one of the two, both can be in the list.
      changed: false,
      opinion: [sample.rating, sample.favorite],
    }));
    /** What the visitor changed or added, as it must stay. */
    const kept = new Map();
    /** What the visitor deleted. */
    const gone = new Set();
    await publish(demo());

    for (let step = 0; step < STEPS; step++) {
      const dish = dishes[random(dishes.length)];
      const ids = [dish.sample.id, dish.publicId].filter(localHasRecipe);
      const id = ids[random(ids.length)];
      const action = ['owner', 'owner', 'owner', 'rate', 'rate', 'change', 'delete', 'add', 'restore'][random(9)];
      log.push(`${action} ${dish.sample.id} ${id ?? ''}`);
      let heldId;
      if (action === 'owner') {
        dish.owner = ['app', 'hidden', 'mine'][random(3)];
        dish.version = random(2);
        log.push(`  ${dish.owner} ${dish.version}`);
        await publish(
          demo(
            dishes
              .filter(({ owner }) => owner === 'mine')
              .map(({ publicId, sample, version }) => offer(publicId, { replaces: sample.id, title: `v${version}` })),
            dishes.filter(({ owner }) => owner === 'hidden').map(({ sample }) => sample.id)
          )
        );
        if (random(2) === 0) heldId = id;
      } else if (action === 'add') {
        const [own] = localImportRecipes([{ title: `Own ${step}` }]).recipes;
        kept.set(own.id, get(own.id));
      } else if (action === 'restore') {
        localRestoreSampleRecipes('missing');
        gone.clear();
        for (const one of dishes.filter(({ deleted }) => deleted)) {
          one.deleted = false;
          one.opinion = one.owner === 'mine' ? [0, false] : [one.sample.rating, one.sample.favorite];
        }
      } else if (id !== undefined) {
        if (action === 'rate') {
          dish.opinion = [random(6), random(2) === 0];
          edit(id, { rating: dish.opinion[0], favorite: dish.opinion[1] });
          if (kept.has(id)) kept.set(id, get(id));
        } else if (action === 'change') {
          edit(id, { notes: `Mine ${step}` });
          dish.changed = true;
          kept.set(id, get(id));
        } else {
          localDeleteRecipe(id);
          kept.delete(id);
          gone.add(id);
          if (!dish.changed) dish.deleted = true;
        }
      }

      const { recipes, hidden } = getPublicDemo();
      const where = `seed ${seed}\n${log.join('\n')}`;
      if (heldId !== undefined) {
        const open = get(heldId);
        localFollowPublicRecipes(recipes, publicRecipesReadAt(), { heldId }, hidden);
        assert.deepEqual(get(heldId), open, `what is open stays, ${where}`);
        localFollowPublicRecipes(recipes, publicRecipesReadAt(), { onlyId: heldId }, hidden);
      } else localFollowPublicRecipes(recipes, publicRecipesReadAt(), undefined, hidden);

      const list = localLoadRecipes();
      const byId = new Map(list.map((recipe) => [recipe.id, recipe]));
      assert.equal(byId.size, list.length, `no recipe twice, ${where}`);
      for (const [keptId, recipe] of kept) assert.deepEqual(byId.get(keptId), recipe, `kept, ${where}`);
      for (const goneId of gone) assert.equal(byId.has(goneId), false, `stays deleted, ${where}`);
      for (const { sample, publicId, owner, version, deleted, changed, opinion } of dishes) {
        if (changed) continue;
        const expected = deleted || owner === 'hidden' ? [] : [owner === 'mine' ? publicId : sample.id];
        const found = [sample.id, publicId].filter((one) => byId.has(one));
        assert.deepEqual(found, expected, `${sample.id} is there once, ${where}`);
        if (found.length === 0) continue;
        const recipe = byId.get(found[0]);
        assert.deepEqual([recipe.rating, recipe.favorite], opinion, `${sample.id} keeps its rating, ${where}`);
        assert.equal(recipe.title, owner === 'mine' ? `v${version}` : sample.title, where);
      }
      for (const sample of DEMO_RECIPES.slice(4)) assert.ok(byId.has(sample.id), `the others stay, ${where}`);
    }
  }
});
