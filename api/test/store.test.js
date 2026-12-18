// Specification for the local-file recipe store (api/src/store.ts), used when
// COSMOS_ENDPOINT is unset. It seeds only on first run and never overwrites a data file
// it cannot read. Runs in a throwaway directory: the store writes to <cwd>/.data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-vault-store-'));
const dataFile = path.join(tmp, '.data', 'recipes.json');
delete process.env.COSMOS_ENDPOINT;
process.chdir(tmp);
const { getRecipeStore } = require('../dist/store');

test.after(() => {
  process.chdir(os.tmpdir());
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('first run with no data file seeds it', async () => {
  const recipes = await getRecipeStore().listByUser('local-dev-user');
  assert.ok(recipes.length > 0);
  assert.ok(fs.existsSync(dataFile));
});

test('a corrupt data file is an error and is left untouched', async () => {
  fs.writeFileSync(dataFile, '{ not json', 'utf8');
  await assert.rejects(getRecipeStore().listByUser('local-dev-user'), SyntaxError);
  assert.equal(fs.readFileSync(dataFile, 'utf8'), '{ not json');
});
