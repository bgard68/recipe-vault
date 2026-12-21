// e2e/start-api.mjs deletes its data folder recursively. A wrong RECIPE_VAULT_E2E_DATA_DIR must be
// refused before that delete, so it can never remove anything but the run's own temp folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DATA_DIR_NAME, safeDataDir } from '../e2e/dataDirGuard.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'e2e', 'start-api.mjs');

test('accepts only <temp>/recipe-vault-e2e', () => {
  const root = tmpdir();
  assert.equal(safeDataDir(path.join(root, DATA_DIR_NAME), root), path.join(path.resolve(root), DATA_DIR_NAME));
  for (const bad of [
    undefined,
    '',
    '   ',
    '.',
    root,
    path.join(root, 'other'),
    path.join(root, DATA_DIR_NAME, '..'),
    path.join(root, 'x', DATA_DIR_NAME),
    path.join(path.dirname(fileURLToPath(import.meta.url)), DATA_DIR_NAME),
  ]) {
    assert.throws(() => safeDataDir(bad, root), undefined, `should refuse ${JSON.stringify(bad)}`);
  }
});

test('the script refuses a wrong folder and deletes nothing', () => {
  const victim = mkdtempSync(path.join(tmpdir(), 'rv-guard-'));
  const sentinel = path.join(victim, 'keep.txt');
  writeFileSync(sentinel, 'keep');
  try {
    const env = { ...process.env, RECIPE_VAULT_E2E_DATA_DIR: victim, RECIPE_VAULT_E2E_API_URL: 'http://127.0.0.1:1' };
    delete env.WEBSITE_SITE_NAME;
    const run = spawnSync(process.execPath, [script], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /Refusing to delete it/);
    assert.ok(existsSync(sentinel), 'the folder named by the variable must be left alone');
  } finally {
    rmSync(victim, { recursive: true, force: true });
  }
});
