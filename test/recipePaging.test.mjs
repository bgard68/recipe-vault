// The recipe list is read a page at a time and merged: GET /api/recipes?limit=N&continuation=T.
// npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  IncompleteListError,
  loadAllRecipePages,
  parseContinuationToken,
  RECIPE_PAGE_SIZE,
  recipeListUrl,
} from '../src/api/recipeListPages.ts';
import { loadRecipes, replaceApiDependenciesForTests } from '../src/api/recipesApi.ts';

const recipe = (id) => ({ id, title: id });

/** A page source that serves the given pages in order and records the tokens it was asked for. */
function pagesOf(pages) {
  const asked = [];
  const fetchPage = async (continuation) => {
    asked.push(continuation);
    const page = pages[asked.length - 1];
    if (!page) throw new Error(`asked for page ${asked.length}, only ${pages.length} exist`);
    return page;
  };
  return { fetchPage, asked };
}

test('the first page URL asks for RECIPE_PAGE_SIZE recipes; later pages add the encoded token', () => {
  assert.equal(RECIPE_PAGE_SIZE, 100);
  assert.equal(recipeListUrl('https://api', null), 'https://api/api/recipes?limit=100');
  assert.equal(
    recipeListUrl('', 'a b&c=+/'),
    '/api/recipes?limit=100&continuation=a+b%26c%3D%2B%2F',
    'the token is query-encoded, so it cannot add parameters'
  );
});

test('every page is fetched and merged in order, versions included, until a page has no token', async () => {
  const { fetchPage, asked } = pagesOf([
    { storage: 'cosmos', recipes: [recipe('a'), recipe('b')], etags: { a: '"1"', b: '"2"' }, continuationToken: 't1' },
    { storage: 'cosmos', recipes: [recipe('c')], etags: { c: '"3"' }, continuationToken: 't2' },
    { storage: 'cosmos', recipes: [recipe('d')], etags: { d: '"4"' }, continuationToken: null },
  ]);
  const list = await loadAllRecipePages(fetchPage);
  assert.deepEqual(asked, [null, 't1', 't2']);
  assert.deepEqual(list.recipes.map((r) => r.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual([...list.etags], [['a', '"1"'], ['b', '"2"'], ['c', '"3"'], ['d', '"4"']]);
  assert.equal(list.storage, 'cosmos');
});

test('an API without paging (no continuationToken field) is read in one request', async () => {
  const { fetchPage, asked } = pagesOf([{ storage: 'local-file', recipes: [recipe('a')], etags: { a: '"1"' } }]);
  const list = await loadAllRecipePages(fetchPage);
  assert.deepEqual(asked, [null]);
  assert.deepEqual(list.recipes.map((r) => r.id), ['a']);
  assert.equal(list.storage, 'local-file');
});

test('a token the API already sent would loop for ever, so the load fails instead', async () => {
  const { fetchPage, asked } = pagesOf([
    { storage: 'cosmos', recipes: [recipe('a')], continuationToken: 't1' },
    { storage: 'cosmos', recipes: [recipe('b')], continuationToken: 't2' },
    { storage: 'cosmos', recipes: [recipe('c')], continuationToken: 't1' },
  ]);
  await assert.rejects(loadAllRecipePages(fetchPage), IncompleteListError);
  assert.equal(asked.length, 3, 'stops at the repeat, without asking again');
});

test('a recipe on two pages (moved by an edit between reads) appears once, as last read', async () => {
  const { fetchPage } = pagesOf([
    { storage: 'cosmos', recipes: [recipe('a'), { id: 'b', title: 'old' }], etags: { b: '"1"' }, continuationToken: 't1' },
    { storage: 'cosmos', recipes: [{ id: 'b', title: 'new' }], etags: { b: '"2"' }, continuationToken: null },
  ]);
  const list = await loadAllRecipePages(fetchPage);
  assert.deepEqual(list.recipes, [recipe('a'), { id: 'b', title: 'new' }]);
  assert.equal(list.etags.get('b'), '"2"');
});

test('a malformed token is refused, not sent back', () => {
  assert.equal(parseContinuationToken(null), null);
  assert.equal(parseContinuationToken(undefined), null);
  assert.equal(parseContinuationToken('abc'), 'abc');
  for (const bad of ['', 42, {}, ['t'], true, 'x'.repeat(8193)]) {
    assert.throws(() => parseContinuationToken(bad), IncompleteListError, `accepted ${JSON.stringify(bad)?.slice(0, 20)}`);
  }
});

test('loadRecipes end to end: follows the tokens over HTTP and merges the pages', async () => {
  const urls = [];
  const pages = [
    { storage: 'cosmos', recipes: [recipe('a')], etags: { a: '"1"' }, continuationToken: 'next one' },
    { storage: 'cosmos', recipes: [recipe('b')], etags: { b: '"2"' }, continuationToken: null },
  ];
  const fetch = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify(pages[urls.length - 1]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const restore = replaceApiDependenciesForTests({ getToken: async () => 'token', retry: { fetch } });
  try {
    const result = await loadRecipes('cosmos');
    assert.deepEqual(urls, ['/api/recipes?limit=100', '/api/recipes?limit=100&continuation=next+one']);
    assert.deepEqual(result.recipes.map((r) => r.id), ['a', 'b']);
    assert.deepEqual([...result.etags], [['a', '"1"'], ['b', '"2"']]);
    assert.equal(result.storage, 'cosmos');
  } finally {
    restore();
  }
});
