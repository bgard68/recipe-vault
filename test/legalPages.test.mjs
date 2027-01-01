// privacy.html and terms.html are plain static pages: the CSP forbids inline code, the privacy page
// says it contacts no other site, and neither may publish an email address.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import viteConfig from '../vite.config.ts';

// The pages are only parsed here. Without this happy-dom logs an error for each stylesheet it
// does not load, which buries the results.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const parse = (file) => new DOMParser().parseFromString(read(file), 'text/html');
const allElements = (doc) => [...doc.querySelectorAll('*')];

for (const page of ['privacy.html', 'terms.html']) {
  test(`${page} has no scripts, inline styles or event handlers`, () => {
    const doc = parse(page);
    assert.equal(doc.querySelectorAll('script, style').length, 0);
    const inline = allElements(doc).flatMap((el) =>
      [...el.attributes].map((a) => a.name).filter((name) => name === 'style' || /^on/i.test(name))
    );
    assert.deepEqual(inline, []);
    assert.doesNotMatch(read(page), /javascript:/i);
  });

  test(`${page} loads nothing but its own icon and stylesheet`, () => {
    const doc = parse(page);
    assert.deepEqual(
      [...doc.querySelectorAll('link')].map((l) => [l.getAttribute('rel'), l.getAttribute('href')]),
      [
        ['icon', '/favicon.svg'],
        ['stylesheet', '/src/legal.css'],
      ]
    );
    const loaders = 'img, picture, source, iframe, frame, object, embed, video, audio, form, base, svg, meta[http-equiv]';
    assert.equal(doc.querySelectorAll(loaders).length, 0);
    assert.equal(doc.querySelectorAll('[src], [srcset], [ping]').length, 0);
  });

  test(`${page} has a language, a title, a main heading and a link back to the app`, () => {
    const doc = parse(page);
    assert.equal(doc.documentElement.getAttribute('lang'), 'en');
    assert.match(doc.querySelector('title').textContent, /\S.*RecipeVault/);
    assert.equal(doc.querySelectorAll('h1').length, 1);
    assert.ok(doc.querySelector('a[href="/"]'), 'no link back to the app');
  });

  test(`${page} links only to the app, its demo, the other page and the public issues page`, () => {
    const other = page === 'privacy.html' ? '/terms.html' : '/privacy.html';
    const links = new Set([...parse(page).querySelectorAll('a')].map((a) => a.getAttribute('href')));
    assert.deepEqual([...links].sort(), ['/', '/?demo', other, 'https://github.com/bgard68/recipe-vault/issues'].sort());
  });

  // A date that is filled in late is written as [MOVE-DATE]. No such page may be published.
  test(`${page} has no placeholder left to fill in`, () => {
    assert.deepEqual(read(page).match(/\[[^\]]*\]/g) ?? [], []);
  });

  test(`${page} publishes no email address`, () => {
    assert.doesNotMatch(read(page), /mailto:|[\w.+-]+(@|&#64;|&#x40;|&commat;)[\w-]+/i);
  });

  test(`${page} is a Vite input, so the build ships it`, () => {
    const inputs = Object.values(viteConfig.build.rolldownOptions.input).map((file) => path.resolve(file));
    assert.ok(inputs.includes(path.join(root, page)), `${page} is not in vite.config.ts`);
  });
}

test('the stylesheet makes no requests of its own', () => {
  assert.doesNotMatch(read('src/legal.css'), /@import|url\(|https?:/i);
});
