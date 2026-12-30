// The page behind a share link, opened the way a browser opens it: through src/main.tsx. No
// sign-in code, no request but its own, nothing stored, and hostile tokens and answers handled.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';
import ts from 'typescript';

registerHooks({
  // "main.tsx?run=2" is main.tsx started afresh, as by loading the page again.
  load: (url, context, nextLoad) =>
    url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : nextLoad(url.replace(/\?run=\d+$/, ''), context),
});
const { readSharedRecipe, toSharedRecipe } = await import('../src/api/shareApi.ts');
const { buildReportLink, isReportAddress } = await import('../src/utils/shareLink.ts');
const { SharedRecipePage } = await import('../src/components/SharedRecipePage.tsx');

const TOKEN = 'a-B_'.repeat(10) + 'xyz';
const OTHER = 'Z'.repeat(43);
const RECIPE = {
  title: 'Soup',
  description: 'Warm.',
  category: 'Dinner',
  difficulty: 'Easy',
  prepTime: 5,
  cookTime: 70,
  servings: 2,
  tags: ['quick'],
  ingredients: [{ id: 'i', amount: '1 1/2', unit: 'cups', item: 'stock' }],
  steps: ['Boil'],
  imageUrl: 'https://photos.example/soup.jpg',
  sourceUrl: 'https://cook.example/soup',
};
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const REPORT = 'reports+rv@example.test';
const found = (recipe, reportEmail = REPORT) => json(200, { recipe, reportEmail });
const DEAD = () => json(404, { error: 'This link does not work. It may have been turned off.' });

const realFetch = globalThis.fetch;
const realError = console.error;
const realAdd = window.addEventListener;
const realReload = window.location.reload;
let sent;
let answer;
let hashListeners;
let reloads;
let root;
let run = 0;

beforeEach(() => {
  sent = [];
  answer = () => found(RECIPE);
  hashListeners = [];
  reloads = 0;
  console.error = () => undefined; // Failures are logged by design.
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), init });
    return answer(String(url), init);
  };
  window.addEventListener = function (type, listener, ...rest) {
    if (type === 'hashchange') hashListeners.push(listener);
    else realAdd.call(this, type, listener, ...rest);
  };
  window.location.reload = () => (reloads += 1);
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  // main.tsx keeps its React root to itself, so what that page put outside #root is removed here.
  root?.remove();
  root = undefined;
  noindex()?.remove();
  globalThis.fetch = realFetch;
  console.error = realError;
  window.addEventListener = realAdd;
  window.location.reload = realReload;
  window.history.replaceState(null, '', '/');
});

/** Loads the page at this address. */
async function openSite(address) {
  window.history.replaceState(null, '', address);
  root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  run += 1;
  await act(async () => {
    await import(`../src/main.tsx?run=${run}`);
  });
}

/** Edits the part after # in the address bar. */
async function editHash(hash) {
  window.history.replaceState(null, '', `/${hash}`);
  await act(async () => hashListeners.forEach((listener) => listener(new Event('hashchange'))));
}

const page = (token = TOKEN) => render(h(SharedRecipePage, { token }));
const noindex = () => document.querySelector('meta[name="robots"][content="noindex"]');

test('a share link shows the recipe with one request, the token only in its body, and stores nothing', async () => {
  await openSite(`/#share=${TOKEN}`);
  await screen.findByRole('heading', { name: 'Soup' });
  // StrictMode mounts twice, and the first request is aborted; both are this one.
  assert.ok(sent.length > 0);
  for (const { url, init } of sent) {
    assert.equal(url, '/api/shared');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), { token: TOKEN });
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error', 'a redirect would carry the token to another address');
  }
  assert.equal(localStorage.length + sessionStorage.length, 0);
  assert.equal(window.location.hash, `#share=${TOKEN}`, 'a reload would lose the recipe');
});

test('neither main.tsx nor the shared page loads MSAL, sign-in or App', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const seen = new Set();
  const packages = new Set();
  const visit = (file) => {
    if (seen.has(file) || file.endsWith('.css')) return;
    seen.add(file);
    const { statements } = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of statements) {
      // Static imports only: "import type" is erased, and import() waits until it is called.
      if (!statement.moduleSpecifier || statement.importClause?.isTypeOnly || statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith('.')) {
        packages.add(specifier);
        continue;
      }
      const base = path.resolve(path.dirname(file), specifier);
      visit([base, `${base}.ts`, `${base}.tsx`].find((f) => /\.\w+$/.test(f) && existsSync(f)));
    }
  };
  visit(path.join(src, 'main.tsx'));
  visit(path.join(src, 'components', 'SharedRecipePage.tsx'));
  const names = [...seen].map((f) => path.basename(f));
  assert.ok(names.includes('shareApi.ts') && names.includes('authenticatedFetch.ts'), 'the walk missed imports');
  assert.deepEqual([...packages].sort(), ['lucide-react', 'react', 'react-dom/client']);
  assert.deepEqual(names.filter((n) => n === 'App.tsx' || (n.startsWith('auth') && !['authenticatedFetch.ts', 'authSessionStore.ts'].includes(n))), []);
});

for (const token of ['', 'short', TOKEN + 'A', TOKEN.slice(1) + '\n', TOKEN.slice(1) + '/', '../../api/me/data', '<img src=x>', '%41'.repeat(43)]) {
  test(`the malformed token ${JSON.stringify(token)} gets the plain message and no request`, async () => {
    page(token);
    assert.match(screen.getByRole('alert').textContent, /This link does not work/);
    await act(async () => undefined);
    assert.deepEqual(sent, []);
  });
}

test('a damaged link opens the shared page, not the app', async () => {
  await openSite('/#share=broken');
  assert.match((await screen.findByRole('alert')).textContent, /This link does not work/);
  assert.deepEqual(sent, []);
});

test('a dead link says so; a 404 that is not the API\'s, a 500 or an unreadable answer does not', async () => {
  answer = DEAD;
  page();
  assert.equal(
    (await screen.findByRole('alert')).textContent,
    'This link does not work. It may have been turned off. Part of it may also be missing. Ask the person who sent it for a new one.'
  );
  cleanup();
  const html = (status) => new Response('<p>Hi</p>', { status, headers: { 'Content-Type': 'text/html' } });
  const garbled = () => new Response('{"title":', { status: 200, headers: { 'Content-Type': 'application/json' } });
  for (const other of [() => html(404), () => html(200), () => json(500, {}), garbled, () => json(200, null), () => json(200, [])]) {
    answer = other;
    page();
    assert.match((await screen.findByRole('alert')).textContent, /could not load this recipe/);
    cleanup();
  }
});

test('Try again loads the recipe and keeps focus on the page', async () => {
  answer = () => json(429, { error: 'x' });
  page();
  assert.match((await screen.findByRole('alert')).textContent, /too many requests/);
  answer = () => found(RECIPE);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(document.activeElement === screen.getByRole('main'), 'the page has focus');
  await screen.findByRole('heading', { name: 'Soup' });
});

test('while the service starts, the page says so and tries again', async () => {
  const answers = [() => json(503, {}), () => found(RECIPE)];
  answer = () => answers.shift()();
  page();
  assert.match(screen.getByRole('status').textContent, /Loading/);
  await waitFor(() => assert.match(screen.getByRole('status').textContent, /Waking up/));
  await screen.findByRole('heading', { name: 'Soup' }, { timeout: 5000 });
});

test('leaving the page stops the tries', async () => {
  answer = () => json(503, {});
  const controller = new AbortController();
  const left = new Error('left');
  const sleep = async () => controller.abort(left);
  await assert.rejects(readSharedRecipe(TOKEN, { signal: controller.signal, sleep }), (err) => err === left);
  assert.equal(sent.length, 1);
});

test('a browser without AbortSignal.any reads the recipe, and leaving and the time limit still end a try', async () => {
  const { any: realAny, timeout: realTimeout } = AbortSignal;
  AbortSignal.any = undefined;
  const limits = [];
  AbortSignal.timeout = (ms) => {
    const limit = new AbortController();
    limits.push({ ms, limit });
    return limit.signal;
  };
  // Settles only when its signal aborts, as fetch does while no answer comes.
  const hang = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
  let waits = 0;
  const sleep = async () => {
    waits += 1;
  };
  try {
    const read = await readSharedRecipe(TOKEN, { signal: new AbortController().signal, sleep });
    assert.deepEqual([read.kind, read.recipe?.title, sent.length, waits], ['found', 'Soup', 1, 0]);

    answer = hang;
    const page = new AbortController();
    const left = new Error('left');
    const leaving = readSharedRecipe(TOKEN, { signal: page.signal, sleep });
    page.abort(left);
    await assert.rejects(leaving, (err) => err === left);
    assert.deepEqual([sent.length, waits], [2, 0], 'it tried again after the page was left');

    const slow = readSharedRecipe(TOKEN, { signal: new AbortController().signal, sleep });
    answer = () => found(RECIPE);
    assert.equal(limits.at(-1).ms, 30_000);
    limits.at(-1).limit.abort(new DOMException('No answer', 'TimeoutError'));
    assert.equal((await slow).kind, 'found');
    assert.deepEqual([sent.length, waits], [4, 1], 'one try ended by its limit, then one more');
  } finally {
    AbortSignal.any = realAny;
    AbortSignal.timeout = realTimeout;
  }
});

test('an answer over 4 MiB is refused, though the recipe in it is fine', async () => {
  const body = JSON.stringify({ recipe: RECIPE, reportEmail: REPORT });
  const read = async (length) => {
    answer = () => new Response(body.padEnd(length), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return (await readSharedRecipe(TOKEN, { signal: new AbortController().signal })).kind;
  };
  assert.equal(await read(4 * 1024 * 1024), 'found');
  assert.equal(await read(4 * 1024 * 1024 + 1), 'failed');
});

test('hostile values are shown as text, and hostile links are not links', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  answer = () => found({ ...RECIPE, title: evil, description: evil, tags: [evil], steps: [evil], ingredients: [{ item: evil }], imageUrl: 'javascript:alert(1)', sourceUrl: 'javascript:alert(1)' });
  page();
  await screen.findByRole('heading', { name: evil });
  assert.equal(document.querySelectorAll('img, script').length, 0);
  assert.equal(document.querySelectorAll('a[href^="javascript"]').length, 0);
  assert.ok(!screen.queryByRole('button', { name: 'Show photo' }));
});

test('an answer is made well-typed, and one over the limits is refused', () => {
  const odd = toSharedRecipe({ title: ' Soup ', category: 'x', servings: 1e9, prepTime: -5, steps: 'no', tags: [1, 'A'], ingredients: [null, { item: 'salt' }] });
  assert.deepEqual([odd.title, odd.category, odd.servings, odd.prepTime, odd.steps, odd.tags], ['Soup', 'Dinner', 100, 0, [], ['a']]);
  assert.deepEqual(odd.ingredients, [{ id: '', amount: '', unit: '', item: 'salt' }]);

  // Private fields are dropped even if a server sent them.
  const leaky = toSharedRecipe({ ...RECIPE, userId: 'u', notes: 'n', rating: 5, favorite: true });
  assert.deepEqual(Object.keys(leaky).sort(), Object.keys(RECIPE).sort());

  assert.ok(toSharedRecipe({ ...RECIPE, steps: Array(100).fill('s'.repeat(2000)) }));
  for (const over of [{ title: '' }, { title: 'x'.repeat(201) }, { description: 'x'.repeat(2001) }, { steps: Array(101).fill('s') }, { steps: ['s'.repeat(2001)] }, { ingredients: Array(201).fill({ item: 'i' }) }, { ingredients: [{ item: 'i'.repeat(301) }] }, { tags: ['t'.repeat(51)] }]) {
    assert.equal(toSharedRecipe({ ...RECIPE, ...over }), null, JSON.stringify(over).slice(0, 60));
  }
  assert.equal(toSharedRecipe({ ...RECIPE, sourceUrl: `https://a.example/${'x'.repeat(2048)}` }).sourceUrl, undefined);
});

test('the photo is asked for only after a click that names its site, without a referrer', async () => {
  page();
  const show = await screen.findByRole('button', { name: 'Show photo' });
  assert.ok(!document.querySelector('img'));
  assert.match(document.body.textContent, /loaded from photos\.example/);
  fireEvent.click(show);
  const photo = screen.getByRole('img', { name: 'Soup' });
  assert.equal(photo.getAttribute('src'), RECIPE.imageUrl);
  assert.equal(photo.getAttribute('referrerpolicy'), 'no-referrer');
  fireEvent.error(photo);
  assert.match(screen.getByRole('alert').textContent, /photo could not be loaded/);
});

test('the page names the source site, says who shared it, and links to the app and the legal pages', async () => {
  page();
  const source = await screen.findByRole('link', { name: /Original source: cook\.example/ });
  assert.match(source.getAttribute('rel'), /noopener noreferrer/);
  assert.match(document.body.textContent, /Shared by a RecipeVault user\. RecipeVault has not checked it\./);
  const href = (name) => screen.getByRole('link', { name }).getAttribute('href');
  assert.deepEqual([href('Open RecipeVault'), href('Privacy Policy'), href('Terms of Use')], ['/', '/privacy.html', '/terms.html']);
});

test('Report this recipe opens an email to the address the API gave, naming the link', async () => {
  // A title that would add a recipient, a header or a second body if it were not encoded, and a
  // lone surrogate, which encodeURIComponent throws on.
  const title = 'Soup&bcc=x@evil.example?body=no#\r\nBcc: y@evil.example\u2028\ud800';
  answer = () => found({ ...RECIPE, title });
  window.history.replaceState(null, '', `/#share=${TOKEN}`);
  page();
  const href = (await screen.findByRole('link', { name: 'Report this recipe' })).getAttribute('href');
  assert.match(href, /^mailto:reports%2Brv@example\.test\?subject=[^&?#\s]+&body=[^&?#\s]+$/);
  const fields = Object.fromEntries(href.split('?')[1].split('&').map((f) => f.split('=').map(decodeURIComponent)));
  assert.equal(fields.subject, 'Report a shared recipe: Soup&bcc=x@evil.example?body=no# Bcc: y@evil.example \ufffd');
  assert.equal(fields.body, `What is wrong with this recipe?\r\n\r\n\r\nThe recipe: http://localhost/#share=${TOKEN}`);

  // Nowhere else on the page.
  const holders = [...document.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => a.value.includes(TOKEN)));
  assert.equal(holders.length, 1);
  assert.ok(!document.body.textContent.includes(TOKEN));
});

test('characters that turn the text direction round are left out of the email subject', () => {
  const title = 'Soup\u202egpj.exe\u202c \u2066a\u2069\u200e\u200f\u061c שלום';
  const subject = new URL(buildReportLink('a@b.co', title, 'https://x.example/')).searchParams.get('subject');
  assert.equal(subject, 'Report a shared recipe: Soupgpj.exe a שלום');
});

test('an answer without a proper report address is a failed load', () => {
  const good = ['a@b.co', `${'a'.repeat(64)}@example.test`];
  const bad = [undefined, null, 5, '', 'a@b', 'a@b.', '@b.co', 'a@b@c.co', 'a@b.co,c@d.co', 'a@b.co?bcc=c@d.co', 'a@b.co\n', 'a b@c.co', '<a@b.co>', 'a%0a@b.co', 'javascript:x@b.co', `${'a'.repeat(65)}@b.co`, `a@${'b.'.repeat(130)}co`];
  assert.deepEqual(good.map(isReportAddress), [true, true]);
  assert.deepEqual(bad.filter(isReportAddress), []);
  return Promise.all(
    [null, 'a@b.co?bcc=c@d.co'].map(async (email) => {
      answer = () => found(RECIPE, email);
      const result = await readSharedRecipe(TOKEN, { signal: new AbortController().signal });
      assert.deepEqual(result, { kind: 'failed' });
    })
  );
});

test('servings scale the amounts, and Print prints', async () => {
  const realPrint = window.print;
  let prints = 0;
  window.print = () => (prints += 1);
  try {
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Increase servings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase servings' }));
    assert.match(screen.getByRole('checkbox').closest('label').textContent, /^3 cups stock$/);
    fireEvent.click(screen.getByRole('button', { name: 'Print recipe' }));
    assert.equal(prints, 1);
  } finally {
    window.print = realPrint;
  }
});

test('with other servings, the page says and prints which servings the steps are written for', async () => {
  page();
  const line = () => screen.queryByText('Any amounts below are for 2 servings.');
  const increase = await screen.findByRole('button', { name: 'Increase servings' });
  assert.equal(line(), null);
  fireEvent.click(increase);
  assert.ok(line());
  assert.equal(line().closest('.no-print'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Decrease servings' }));
  assert.equal(line(), null);
});

test('search engines are told to stay away only while the page is shown, and headings are in order', async () => {
  const { unmount } = page();
  await screen.findByRole('heading', { name: 'Soup' });
  assert.ok(noindex());
  assert.equal(document.title, 'Soup - RecipeVault');
  assert.deepEqual([...document.querySelectorAll('h1, h2, h3')].map((e) => e.tagName), ['H1', 'H2', 'H3', 'H3']);
  unmount();
  // Compared as a boolean: printing an element from happy-dom in a failure takes minutes.
  assert.ok(!noindex());
});

test("the tab has the recipe's name as soon as the recipe is on the page", async () => {
  let titleThen;
  const observer = new MutationObserver(() => {
    if (titleThen === undefined && document.querySelector('.detail-title')) titleThen = document.title;
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    page();
    await screen.findByRole('heading', { name: 'Soup' });
  } finally {
    observer.disconnect();
  }
  assert.equal(titleThen, 'Soup - RecipeVault');
});

test('editing the address to another share link shows that one', async () => {
  answer = (url, init) => found({ ...RECIPE, title: init.body.includes(OTHER) ? 'Cake' : 'Soup' });
  await openSite(`/#share=${TOKEN}`);
  await screen.findByRole('heading', { name: 'Soup' });
  await editHash(`#share=${OTHER}`);
  await screen.findByRole('heading', { name: 'Cake' });
  assert.ok(!screen.queryByRole('heading', { name: 'Soup' }));
  assert.equal(reloads, 0);
});

test('while another link loads, the earlier recipe is gone', async () => {
  let give;
  const second = new Promise((resolve) => (give = resolve));
  answer = (url, init) => (init.body.includes(OTHER) ? second.then(() => found({ ...RECIPE, title: 'Cake' })) : found(RECIPE));
  await openSite(`/#share=${TOKEN}`);
  await screen.findByRole('heading', { name: 'Soup' });
  await editHash(`#share=${OTHER}`);
  assert.ok(!screen.queryByRole('heading', { name: 'Soup' }));
  assert.match(document.body.textContent, /Loading the recipe/);
  await act(async () => give());
  await screen.findByRole('heading', { name: 'Cake' });
});

test('taking the link out of the address loads the app', async () => {
  await openSite(`/#share=${TOKEN}`);
  await editHash('');
  assert.equal(reloads, 1);
});

test('a link pasted into the signed-in app asks first, and the session and an open form stay', async () => {
  sessionStorage.setItem('recipe-vault.local-preview.v1', JSON.stringify({ displayName: 'Alex' }));
  answer = (url) => (url.includes('/api/health') ? json(200, { storage: 'cosmos' }) : json(200, { storage: 'cosmos', recipes: [], etags: {}, continuationToken: null }));
  await openSite('/');
  fireEvent.click(await screen.findByRole('button', { name: /New Recipe/ }));
  fireEvent.change(document.querySelector('input[name="title"]'), { target: { value: 'Half written' } });

  await editHash(`#share=${TOKEN}`);
  const box = await screen.findByRole('dialog', { name: 'Open the shared recipe?' });
  assert.ok(box.contains(document.activeElement));
  const open = screen.getByRole('link', { name: 'Open in a new tab' });
  assert.equal(open.getAttribute('href'), `/#share=${TOKEN}`);
  assert.equal(open.getAttribute('target'), '_blank');
  assert.equal(window.location.hash, '', 'a reload of the app would open the recipe instead');
  assert.equal(reloads, 0);
  assert.ok(sent.every(({ url }) => !url.includes('/api/shared')));

  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  await waitFor(() => assert.ok(!screen.queryByRole('dialog', { name: 'Open the shared recipe?' })));
  assert.equal(document.querySelector('input[name="title"]').value, 'Half written');
  assert.ok(!noindex());
});
