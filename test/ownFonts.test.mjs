// The fonts come with the app: no page asks another site for one, and the site's rules allow none.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = read('src/fonts.css');
const files = [...css.matchAll(/url\('\.\/fonts\/([^']+)'\)/g)].map((match) => match[1]);

test('no page and no stylesheet loads anything from another site', () => {
  const pages = ['index.html', 'redirect.html', 'privacy.html', 'terms.html'];
  for (const page of pages) {
    const loaded = [...read(page).matchAll(/<(?:link|script|img)\b[^>]*?\b(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
    assert.ok(loaded.length > 0, `${page} loads something`);
    assert.deepEqual(loaded.filter((url) => /^(https?:)?\/\//.test(url)), [], page);
  }
  const sheets = readdirSync(new URL('../src/', import.meta.url)).filter((file) => file.endsWith('.css'));
  for (const sheet of sheets) assert.doesNotMatch(read(`src/${sheet}`), /@import|url\(\s*['"]?(https?:)?\/\//, sheet);
});

test("the site's security rules allow styles and fonts from the site only", () => {
  const config = JSON.parse(read('staticwebapp.config.json'));
  const policies = [config.globalHeaders, ...config.routes.map((route) => route.headers)]
    .map((headers) => headers?.['Content-Security-Policy'])
    .filter(Boolean);
  assert.ok(policies.length >= 2, 'the policies were found');
  for (const policy of policies) {
    const sources = (name) => policy.split(';').map((part) => part.trim().split(/\s+/)).find(([directive]) => directive === name)?.slice(1);
    assert.deepEqual(sources('font-src'), ["'self'"]);
    assert.deepEqual(sources('style-src'), ["'self'"]);
  }
});

test('every font file is there, is a WOFF2 font too big to be put in the stylesheet, and is used', () => {
  assert.equal(files.length, 4);
  for (const file of files) {
    const font = readFileSync(new URL(`../src/fonts/${file}`, import.meta.url));
    assert.equal(font.toString('latin1', 0, 4), 'wOF2', file);
    // Vite writes a file under 4 KB into the stylesheet as a data: address, which font-src refuses.
    assert.ok(font.length > 4096, file);
  }
  const stored = readdirSync(new URL('../src/fonts/', import.meta.url)).filter((file) => file.endsWith('.woff2'));
  assert.deepEqual(stored.sort(), [...files].sort());
});

test('the fonts the styles name are the ones that are loaded, each with its licence', () => {
  const loaded = new Set([...css.matchAll(/font-family: '([^']+)'/g)].map((match) => match[1]));
  const named = [...read('src/styles.css').matchAll(/--font-\w+: '([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual([...loaded].sort(), named.sort());
  for (const family of loaded) {
    // In public/, which the site serves as it is: the licence has to go with every copy of the font.
    assert.match(read(`public/licenses/${family}-OFL.txt`), /SIL Open Font License, Version 1\.1/);
  }
});
