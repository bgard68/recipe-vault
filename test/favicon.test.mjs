// The tab icon: index.html names a file that the build ships (Vite copies public/ as it is), that
// Static Web Apps serves as itself rather than as index.html, and that holds nothing active.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import viteConfig from '../vite.config.ts';

// index.html is only parsed here: nothing it names is loaded.
window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const parse = (text, type) => new DOMParser().parseFromString(text, type);

test('index.html names the SVG icon, which is in public/', () => {
  const link = parse(read('index.html'), 'text/html').querySelector('link[rel="icon"]');
  assert.equal(link?.getAttribute('href'), '/favicon.svg');
  assert.equal(link.getAttribute('type'), 'image/svg+xml');
  assert.match(read('public/favicon.svg'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="/);
  assert.equal(viteConfig.publicDir, undefined, 'public/ is the folder Vite copies by default');
});

test('the icon runs nothing and loads nothing', () => {
  const svg = parse(read('public/favicon.svg'), 'image/svg+xml');
  const elements = [...svg.querySelectorAll('*')];
  assert.ok(elements.length > 1);
  assert.doesNotMatch(read('public/favicon.svg'), /url\s*\(/i);
  const active = /^(script|style|image|use|foreignObject|a|set|animate.*)$/i;
  assert.deepEqual(elements.map((el) => el.tagName).filter((name) => active.test(name)), []);
  const attributes = elements.flatMap((el) => [...el.attributes].map((a) => a.name));
  assert.deepEqual(attributes.filter((name) => /^on|href$|^style$/i.test(name)), []);
});

test('the site serves the icon itself, and its content policy allows it', () => {
  const config = JSON.parse(read('staticwebapp.config.json'));
  assert.ok(config.navigationFallback.exclude.includes('/*.svg'));
  assert.match(config.globalHeaders['Content-Security-Policy'], /img-src 'self'/);
});
