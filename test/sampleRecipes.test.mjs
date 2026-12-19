// The sample recipes exist twice: in the SPA (browser-preview mode) and in the API, which gives
// them to every new account. These tests keep the two copies identical and pin the restore rules
// browser-preview mode applies, which must match the API's POST /api/recipes/samples/restore.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { canonicalSampleId, restoreSamplesInList } from '../src/api/sampleRestore.ts';

const SERVER_SAMPLES = new URL(
  '../server/src/RecipeVault.Infrastructure/Samples/sample-recipes.json',
  import.meta.url
);

// Everything a user sees. userId differs by design; timestamps are stamped when a sample is
// given to an account, so they are not part of the content.
const contentOf = ({ userId: _userId, createdAt: _createdAt, updatedAt: _updatedAt, ...rest }) => rest;

test("the app's sample recipes are the same as the API's sample-recipes.json", () => {
  const server = JSON.parse(readFileSync(SERVER_SAMPLES, 'utf8'));
  assert.deepEqual(
    INITIAL_RECIPES.map((r) => r.id),
    server.map((r) => r.id),
    'sample ids (and their order) differ'
  );
  for (const [i, ours] of INITIAL_RECIPES.entries()) {
    assert.deepEqual(contentOf(ours), contentOf(server[i]), `sample ${ours.id} differs`);
  }
});

test('every sample id starts with "seed-", as the API requires', () => {
  for (const r of INITIAL_RECIPES) assert.match(r.id, /^seed-/);
});

const NOW = '2026-06-01T00:00:00.000Z';
const [first, second] = INITIAL_RECIPES;
const mine = { ...first, id: 'recipe-mine', title: 'My own recipe', userId: 'u1' };
const editedSecond = { ...second, title: 'Edited sample', userId: 'u1' };

test('missing: re-adds deleted samples only, and keeps edited samples and user recipes', () => {
  const { next, restored } = restoreSamplesInList([mine, editedSecond], 'missing', 'u1', NOW);
  const expectedIds = INITIAL_RECIPES.map((r) => r.id).filter((id) => id !== second.id);
  assert.deepEqual(restored.map((r) => r.id), expectedIds);
  assert.ok(restored.every((r) => r.userId === 'u1' && r.createdAt === NOW && r.updatedAt === NOW));
  assert.deepEqual(next.find((r) => r.id === second.id), editedSecond);
  assert.deepEqual(next.find((r) => r.id === 'recipe-mine'), mine);
  assert.equal(next.length, INITIAL_RECIPES.length + 1);
});

test('missing: nothing to do when every sample is present', () => {
  const all = INITIAL_RECIPES.map((r) => ({ ...r, userId: 'u1' }));
  const { next, restored } = restoreSamplesInList(all, 'missing', 'u1', NOW);
  assert.equal(restored.length, 0);
  assert.deepEqual(next, all);
});

test('reset: puts edited samples back to the original and still keeps user recipes', () => {
  const { next, restored } = restoreSamplesInList([mine, editedSecond], 'reset', 'u1', NOW);
  assert.equal(restored.length, INITIAL_RECIPES.length);
  const reset = next.find((r) => r.id === second.id);
  assert.deepEqual(contentOf(reset), contentOf(second));
  assert.deepEqual(next.find((r) => r.id === 'recipe-mine'), mine);
  assert.equal(next.length, INITIAL_RECIPES.length + 1);
});

test('restored samples are copies, so editing one cannot change the originals', () => {
  const { restored } = restoreSamplesInList([], 'missing', 'u1', NOW);
  restored[0].tags.push('changed');
  restored[0].ingredients[0].item = 'changed';
  restored[0].steps.push('changed');
  assert.ok(!INITIAL_RECIPES[0].tags.includes('changed'));
  assert.notEqual(INITIAL_RECIPES[0].ingredients[0].item, 'changed');
  assert.ok(!INITIAL_RECIPES[0].steps.includes('changed'));
});

test('old browser-preview "demo-" copies count as the sample and are not duplicated', () => {
  const legacyId = first.id.replace(/^seed-/, 'demo-');
  assert.equal(canonicalSampleId(legacyId), first.id);
  assert.equal(canonicalSampleId('recipe-123'), 'recipe-123');
  const legacy = { ...first, id: legacyId, title: 'Old copy', userId: 'u1' };

  const missing = restoreSamplesInList([legacy], 'missing', 'u1', NOW);
  assert.ok(!missing.restored.some((r) => r.id === first.id));
  assert.ok(missing.next.includes(legacy));

  const reset = restoreSamplesInList([legacy], 'reset', 'u1', NOW);
  assert.ok(!reset.next.some((r) => r.id === legacyId));
  assert.equal(reset.next.filter((r) => r.id === first.id).length, 1);
});
