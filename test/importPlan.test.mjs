// How a backup is split into import requests, and what the user is told at the end. The limits
// are the server's: a request over 100 recipes loses the rest, one over 1 MiB is refused.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { importRecipesRequest } from '../src/api/recipeRequests.ts';
import { ApiError, RequestTimeoutError } from '../src/utils/errors.ts';
import { IMPORT_AGAIN_HINT, IMPORT_ANSWER_UNREADABLE, IMPORT_STILL_SAVING, importMessage } from '../src/utils/importMessage.ts';
import {
  halve,
  importEntries,
  MAX_IMPORT_BODY_BYTES,
  MAX_IMPORT_RECIPES,
  planImport,
  readBackup,
} from '../src/utils/importPlan.ts';

const titled = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ title: `R${i}`, ...extra }));
const planOf = (backup) => planImport(importEntries(backup));
const bodyBytes = (chunk) =>
  Buffer.byteLength(importRecipesRequest('', chunk.map((e) => e.recipe), 'k'.repeat(16)).init.body, 'utf8');
const server = (path) => readFileSync(new URL(`../server/src/${path}`, import.meta.url), 'utf8');

test('the limits are the ones the server enforces', () => {
  const count = /MaxImportCount = (\d+);/.exec(server('RecipeVault.Application/Recipes/RecipeService.cs'));
  const body = /MaxImportBodyBytes = (\d+) \* (\d+);/.exec(server('RecipeVault.WebApi/Endpoints/RecipeEndpoints.cs'));
  assert.equal(Number(count[1]), MAX_IMPORT_RECIPES);
  assert.equal(Number(body[1]) * Number(body[2]), MAX_IMPORT_BODY_BYTES);
});

test('no chunk holds more than 100 recipes, and none is lost or reordered', () => {
  for (const [count, sizes] of [[0, []], [1, [1]], [100, [100]], [101, [100, 1]], [250, [100, 100, 50]]]) {
    const { chunks, tooLarge, total } = planOf(titled(count));
    assert.deepEqual(chunks.map((c) => c.length), sizes);
    assert.deepEqual(chunks.flat().map((e) => e.title), titled(count).map((r) => r.title));
    assert.deepEqual([tooLarge.length, total], [0, count]);
  }
});

test('no request body passes 1 MiB, counted in UTF-8 bytes, and chunks are filled up to it', () => {
  // 30,000 characters that are 3 bytes each: counting characters would pack three times too many.
  const { chunks } = planOf(titled(40, { notes: '\u6c34'.repeat(30_000) }));
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(bodyBytes(chunk) <= MAX_IMPORT_BODY_BYTES, `${bodyBytes(chunk)} bytes`);
  assert.ok(bodyBytes([...chunks[0], chunks[1][0]]) > MAX_IMPORT_BODY_BYTES, 'one more would not have fitted');
  assert.equal(chunks.flat().length, 40);
});

test('a recipe that exactly fills a request fits; one byte more is reported as too large', () => {
  const room = MAX_IMPORT_BODY_BYTES - Buffer.byteLength(JSON.stringify({ recipes: [{ title: 'Big', notes: '' }] }));
  const fits = planOf([{ title: 'Big', notes: 'x'.repeat(room) }]);
  assert.equal(bodyBytes(fits.chunks[0]), MAX_IMPORT_BODY_BYTES);
  assert.equal(fits.tooLarge.length, 0);

  const over = planOf([{ title: 'Before' }, { title: 'Big', notes: 'x'.repeat(room + 1) }, { title: 'After' }]);
  assert.deepEqual(over.chunks.map((c) => c.map((e) => e.title)), [['Before', 'After']]);
  assert.deepEqual(over.tooLarge.map((e) => e.title), ['Big']);
  assert.equal(over.total, 3);
});

test('entries without a title are skipped, and the rest keep their place in the file', () => {
  const entries = importEntries([null, { title: ' ' }, { title: 'A' }, 'text', { title: 7 }, { title: 'B' }]);
  assert.deepEqual(entries.map((e) => [e.position, e.title]), [[2, 'A'], [5, 'B']]);
});

test('a backup is an array or { recipes: [...] }; anything else is refused', () => {
  assert.deepEqual(readBackup('[1]'), [1]);
  assert.deepEqual(readBackup('{"recipes":[2]}'), [2]);
  for (const other of ['null', '3', '{}', '{"recipes":{}}']) assert.equal(readBackup(other), null, other);
  assert.throws(() => readBackup('{'), SyntaxError);
});

test('halving keeps every recipe', () => {
  const [chunk] = planOf(titled(5)).chunks;
  const [first, second] = halve(chunk);
  assert.deepEqual([first.length, second.length], [3, 2]);
  assert.deepEqual([...first, ...second], chunk);
});

// ---- the final message ------------------------------------------------------------------------

const outcome = (over) => ({ total: 250, imported: 250, droppedLinks: 0, tooLarge: [], failure: null, ...over });
const secondChunk = planOf(titled(250)).chunks[1];
const failed = (error) => importMessage(outcome({ imported: 100, failure: { error, chunk: secondChunk } }));

test('a partial failure says how many were imported, how many were not, and that the file holds the rest', () => {
  const message = failed(new ApiError('Storage is unavailable', 500));
  assert.equal(message, `Imported 100 of 250 recipes. 150 not imported: Storage is unavailable. ${IMPORT_AGAIN_HINT}`);
  assert.match(IMPORT_AGAIN_HINT, /file still holds the rest: import it again unchanged/);
});

test('the service\'s "Recipe 5" is renumbered to its place in the file', () => {
  assert.match(failed(new ApiError('Recipe 5: Title is too long.', 400)), /150 not imported: Recipe 105: Title is too long\./);
});

test('a chunk that may have been saved is "not confirmed", never "not imported"', () => {
  for (const err of [
    new ApiError('x', 409),
    new ApiError('x', 503),
    new RequestTimeoutError(30_000, null),
    new TypeError('x'),
    new SyntaxError('a success answer that is not JSON'),
    new ApiError('x', 429, { retried: true, earlierAttemptMayHaveApplied: true }),
  ]) {
    assert.match(failed(err), /150 not confirmed as imported/, String(err));
  }
  assert.ok(failed(new ApiError('x', 409)).includes(IMPORT_STILL_SAVING));
  assert.ok(failed(new SyntaxError('Unexpected token')).includes(IMPORT_ANSWER_UNREADABLE));
  assert.match(failed(new ApiError('x', 429, { retried: true })), /150 not imported/);
});

test('when the file must be corrected, the user is told which recipes to take out first', () => {
  const refused = new ApiError('Recipe 5: Title is too long.', 400);
  const takeOut =
    'Before you import a corrected file, take out the recipes already imported, or they are added again: all those before Recipe 101';
  assert.equal(
    failed(refused),
    `Imported 100 of 250 recipes. 150 not imported: Recipe 105: Title is too long. ${takeOut}.`
  );

  // One recipe before the failure was too large, so it is not among those already imported.
  const [early] = importEntries([{ title: 'Early' }]);
  const withTooLarge = (error) => importMessage(outcome({ imported: 99, tooLarge: [early], failure: { error, chunk: secondChunk } }));
  assert.ok(withTooLarge(refused).endsWith(`"Early". ${takeOut}, except those too large.`), withTooLarge(refused));
  // A failure of the service's own, but the too large recipe still means changing the file.
  const both = withTooLarge(new ApiError('x', 503));
  assert.ok(!both.includes(IMPORT_AGAIN_HINT), both);
  assert.ok(
    both.endsWith(
      `${takeOut}, except those too large. Recipe 101 to Recipe 200 may be saved already: check your list before importing a corrected file.`
    ),
    both
  );
});

test('when nothing was imported there is nothing to take out of the file', () => {
  const [chunk] = planOf(titled(2)).chunks;
  const failure = { error: new ApiError('Recipe 1: No.', 400), chunk };
  assert.equal(
    importMessage(outcome({ total: 2, imported: 0, failure })),
    'Imported 0 of 2 recipes. 2 not imported: Recipe 1: No. Nothing was imported: correct the file, then import it again.'
  );
  assert.equal(
    importMessage(outcome({ total: 1, imported: 0, tooLarge: importEntries([{ title: 'A' }]) })),
    'Imported 0 of 1 recipe. 1 not imported. Too large to import: "A". Make them smaller, then import the file again.'
  );
});

test('recipes too large to import are counted and named', () => {
  const tooLarge = importEntries(['A', 'B', 'C', 'D'].map((title) => ({ title })));
  assert.equal(
    importMessage(outcome({ imported: 246, tooLarge })),
    'Imported 246 of 250 recipes. 4 not imported. Too large to import: "A", "B", "C" and 1 more (Recipe 4). ' +
      'The others are in, and importing this file again would add them again: put only the too large ones, made smaller, in a new file.'
  );
});

test('recipes the service left out of its answer are counted too', () => {
  assert.match(importMessage(outcome({ imported: 248 })), /^Imported 248 of 250 recipes\. 2 not imported\. .*deleted since/);
});
