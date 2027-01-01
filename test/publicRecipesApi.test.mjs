// Reading the owner's public recipes: what is sent (nothing of the visitor's), what is taken from a
// hostile answer, and that an answer which is no list never passes for an empty one. And the owner's calls.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { listPublications, loadCanPublish, removePublication, savePublication } from '../src/api/publicationsApi.ts';
import { loadPublicRecipes } from '../src/api/publicRecipesApi.ts';
import {
  forgetPublicRecipesForTests,
  getPublicRecipes,
  loadPublicRecipesOnce,
  reloadPublicRecipes,
} from '../src/api/publicRecipesStore.ts';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';

const ID = 'seed-pub-0123456789abcdef';
const HASH = 'aaaaaaaaaaaaaaaa';
const realFetch = globalThis.fetch;
const realError = console.error;
let sent;
let answer;

const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const recipe = (more) => ({ id: ID, inDemo: true, title: 'Pie', ingredients: [], steps: [], tags: [], ...more });
const read = (...recipes) => {
  answer = () => json({ recipes });
  return loadPublicRecipes();
};

beforeEach(() => {
  forgetPublicRecipesForTests();
  sent = [];
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init });
    return answer();
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

test('the request carries no cookie, sign-in, address of the page or body', async () => {
  await read();
  const [{ url, init }] = sent;
  assert.match(url, /\/api\/public\/recipes$/);
  assert.equal(init.credentials, 'omit');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.equal(init.headers, undefined);
  assert.equal(init.body, undefined);
});

test('a redirect is not followed, and an answer that does not come is given up after 8 seconds', async () => {
  const realTimeout = AbortSignal.timeout;
  const limit = new AbortController();
  const asked = [];
  AbortSignal.timeout = (ms) => {
    asked.push(ms);
    return limit.signal;
  };
  try {
    globalThis.fetch = (url, init) => {
      sent.push({ url, init });
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    };
    const loading = loadPublicRecipes(new AbortController().signal);
    limit.abort(new DOMException('too late', 'TimeoutError'));
    await assert.rejects(loading, { name: 'TimeoutError' });
  } finally {
    AbortSignal.timeout = realTimeout;
  }
  assert.deepEqual(asked, [8000]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].init.redirect, 'error');
});

test('no call of the owner is sent once the session it belongs to has ended', async () => {
  const ended = { isSessionCurrent: () => false };
  const choices = { inDemo: true, forNewAccounts: false, notes: null, photo: null };
  for (const call of [
    () => loadCanPublish(ended),
    () => listPublications(ended),
    () => savePublication('r1', choices, ended),
    () => removePublication('r1', ended),
  ]) {
    await assert.rejects(call(), { name: 'SessionChangedError' });
  }
  assert.deepEqual(sent, []);
});

test('a recipe is rebuilt with fields of the right type and nothing else', async () => {
  const raw = `{"recipes":[{"id":"${ID}","inDemo":"yes","title":" Pie ","description":{},"category":"Poison","prepTime":"x",
    "servings":1e9,"tags":[1,"Sweet","sweet"],"steps":[null,"Bake"],"notes":["no"],"sourceUrl":"javascript:alert(1)",
    "imageUrl":"https://evil.example/x.png","photo":"../../me","userId":"owner","favorite":true,"rating":5,
    "__proto__":{"polluted":true},"constructor":1,
    "ingredients":[{"id":"same","item":"Flour"},{"id":"same","name":"Egg"},7,{"amount":"1"}]}]}`;
  answer = () => json(raw);
  const [got] = await loadPublicRecipes();
  // Through JSON, which leaves out what is undefined.
  assert.deepEqual(JSON.parse(JSON.stringify(got)), {
    id: ID,
    inDemo: false,
    title: 'Pie',
    description: '',
    category: 'Dinner',
    difficulty: 'Medium',
    prepTime: 10,
    cookTime: 20,
    servings: 100,
    tags: ['sweet'],
    ingredients: [
      { id: 'ing-1', amount: '', unit: '', item: 'Flour' },
      { id: 'ing-2', amount: '', unit: '', item: 'Egg' },
    ],
    steps: ['Bake'],
    notes: '',
  });
  assert.equal(got.polluted, undefined);
  assert.equal({}.polluted, undefined);
});

test('a good link, photo and notes are kept', async () => {
  const [got] = await read(recipe({ sourceUrl: 'https://a.example/pie', photo: HASH, notes: 'Hot' }));
  assert.deepEqual([got.sourceUrl, got.photo, got.notes], ['https://a.example/pie', HASH, 'Hot']);
});

test('unusable entries are left out: ids of samples and of others, repeated ids, oversized content', async () => {
  const got = await read(
    recipe({ id: DEMO_RECIPES[0].id }),
    recipe({ id: '__proto__' }),
    recipe({ id: `${ID}\n` }),
    recipe({ id: 'seed-pub-0123456789ABCDEF' }),
    recipe({ id: 'seed-pub-1111111111111111', steps: Array(101).fill('x') }),
    recipe({ id: 'seed-pub-2222222222222222', title: 'x'.repeat(201) }),
    recipe({ id: 'seed-pub-3333333333333333', notes: 'x'.repeat(200_000) }),
    null,
    recipe({ title: 'First' }),
    recipe({ title: 'Second' })
  );
  assert.deepEqual(got.map((r) => r.title), ['First']);
});

for (const [name, body, status] of [
  ['a web page', '<html></html>'],
  ['null', 'null'],
  ['no list', { recipes: { length: 0 } }],
  ['a huge list', { recipes: Array(101).fill(null) }],
  ['a huge answer', `{"recipes":[],"x":"${'x'.repeat(4 * 1024 * 1024)}"}`],
  ['an error with a list', { recipes: [] }, 503],
]) {
  test(`${name} is a failure and not an empty list`, async () => {
    answer = () => json(body, status);
    await assert.rejects(loadPublicRecipes());
  });
}

test('one page load asks once, also after a failure, and a reload that fails keeps what was read', async () => {
  answer = () => json('', 500);
  await Promise.all([loadPublicRecipesOnce(), loadPublicRecipesOnce()]);
  await loadPublicRecipesOnce();
  assert.equal(sent.length, 1);
  assert.equal(getPublicRecipes(), null);

  answer = () => json({ recipes: [recipe()] });
  await reloadPublicRecipes();
  answer = () => Promise.reject(new TypeError('offline'));
  await reloadPublicRecipes();
  assert.deepEqual(getPublicRecipes().map((r) => r.id), [ID]);
});

test('an answer that comes after a later one does not replace it', async () => {
  let giveOld;
  answer = () => new Promise((resolve) => (giveOld = resolve));
  const old = reloadPublicRecipes();
  answer = () => json({ recipes: [] });
  await reloadPublicRecipes();
  giveOld(json({ recipes: [recipe()] }));
  await old;
  assert.deepEqual(getPublicRecipes(), []);
});

const PUBLICATION = {
  recipeId: 'r/1',
  publicId: ID,
  title: 'Pie',
  inDemo: true,
  forNewAccounts: false,
  includesNotes: false,
  photo: null,
  publishedAt: '2026-01-01T00:00:00Z',
  changed: false,
  notesChanged: false,
  photoChanged: false,
};

test('the owner saves the choices, and only those, and removes with an empty 204', async () => {
  const choices = { inDemo: true, forNewAccounts: false, notes: 'Rest it.\n', photo: HASH };
  answer = () => json(PUBLICATION);
  assert.deepEqual(await savePublication('r/1', { ...choices, title: 'Pie' }), PUBLICATION);
  assert.match(sent[0].url, /\/api\/recipes\/r%2F1\/publication$/);
  assert.equal(sent[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(sent[0].init.body), choices);

  answer = () => new Response(null, { status: 204 });
  await removePublication('r/1');
  assert.equal(sent[1].init.method, 'DELETE');
  answer = () => json('<html></html>');
  await assert.rejects(removePublication('r/1'));
});

test('what an answer does not say of the notes and the photo counts as changed', async () => {
  const { notesChanged: _notes, ...silent } = PUBLICATION;
  answer = () => json({ publications: [{ ...silent, photoChanged: 'false' }, PUBLICATION], limit: 20 });
  const { publications, limit } = await listPublications();
  assert.deepEqual(publications.map((p) => [p.notesChanged, p.photoChanged]), [[true, true], [false, false]]);
  assert.equal(limit, 20);
});

test('an unusable public recipe fails the list rather than looking not public', async () => {
  answer = () => json({ publications: [PUBLICATION, { ...PUBLICATION, publicId: 'x' }], limit: 20 });
  await assert.rejects(listPublications());
});

test('only true lets somebody publish', async () => {
  for (const [canPublish, expected] of [[true, true], ['true', false], [1, false], [undefined, false]]) {
    answer = () => json({ canPublish });
    assert.equal(await loadCanPublish(), expected);
  }
});
