// The CI gate that keeps the E2E set-up out of the production build (e2e/check-production-build.mjs)
// must actually fail on a marked build, and must not pass when there is nothing to check.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { checkBuild, MARKERS } from '../e2e/check-production-build.mjs';

const dirs = [];
function fakeBuild(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rv-dist-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(dir, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('a clean build passes', () => {
  const dir = fakeBuild({ 'index.html': '<div id="root"></div>', 'assets/main.js': 'console.log("app")' });
  assert.deepEqual(checkBuild(dir), []);
});

for (const marker of MARKERS) {
  test(`a build containing ${marker} fails`, () => {
    const dir = fakeBuild({ 'index.html': '<p></p>', 'assets/main.js': `const x = "${marker}";` });
    assert.deepEqual(checkBuild(dir), [`${path.join('assets', 'main.js')} contains "${marker}"`]);
  });
}

test('a missing build fails rather than passing', () => {
  const problems = checkBuild(path.join(tmpdir(), 'rv-dist-does-not-exist-' + process.pid));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /does not exist/);
});

test('a folder with no JavaScript fails rather than passing', () => {
  const dir = fakeBuild({ 'index.html': '<p></p>' });
  assert.equal(checkBuild(dir).length, 1);
});
