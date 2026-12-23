// privacy.html and terms.html show the app's tab icon, by the same link as index.html. The icon
// file, how the site serves it and what the content policy allows are in favicon.test.mjs.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The pages are only parsed here: nothing they name is loaded.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const iconLinks = (page) => {
  const html = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
  const links = new DOMParser().parseFromString(html, 'text/html').querySelectorAll('link[rel="icon"]');
  return [...links].map((link) => link.outerHTML);
};

for (const page of ['privacy.html', 'terms.html']) {
  test(`${page} has the same tab icon as the app`, () => {
    const app = iconLinks('index.html');
    assert.equal(app.length, 1);
    assert.deepEqual(iconLinks(page), app);
  });
}
