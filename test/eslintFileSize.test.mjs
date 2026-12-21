// The lint size limit (eslint.config.js): every source file under src/ is held to 300 lines of
// code, blank lines and comments not counted, so a module that keeps growing fails `npm run
// lint` and is split instead. Tests and the E2E suite are not limited. This pins the rule's
// settings and where it applies, so it cannot be loosened or dropped without a test failing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });
const LIMIT = ['error', { max: 300, skipBlankLines: true, skipComments: true }];

// ESLint reports a configured severity as a number: 2 is "error".
const normalised = (rule) => (rule ? [rule[0] === 2 ? 'error' : rule[0], ...rule.slice(1)] : rule);

test('src/ TypeScript files are limited to 300 lines of code', async () => {
  for (const file of ['src/App.tsx', 'src/components/RecipeFormModal.tsx', 'src/utils/recipeFilters.ts']) {
    const config = await eslint.calculateConfigForFile(file);
    assert.deepEqual(normalised(config.rules['max-lines']), LIMIT, file);
  }
});

test('the E2E tests are not size-limited', async () => {
  const config = await eslint.calculateConfigForFile('e2e/recipes.spec.ts');
  assert.equal(config.rules['max-lines'], undefined);
});
