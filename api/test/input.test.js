// Specification for request input checks (api/src/input.ts): link fields must be http(s)
// URLs, and request bodies are refused once they pass a size limit, without reading the rest.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ReadableStream } = require('node:stream/web');
const { InputError, parseOptionalUrl, readJsonBody } = require('../dist/input');

function request(chunks, headers = {}) {
  let pulled = 0;
  // highWaterMark 0: the stream produces a chunk only when it is read, so `pulled` counts
  // exactly what readJsonBody asked for (the default of 1 pre-reads a chunk at creation).
  const body = new ReadableStream(
    {
      pull(controller) {
        if (pulled >= chunks.length) return controller.close();
        controller.enqueue(new TextEncoder().encode(chunks[pulled++]));
      },
    },
    { highWaterMark: 0 }
  );
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    req: { headers: { get: (n) => map.get(n.toLowerCase()) ?? null }, body },
    pulled: () => pulled,
  };
}

const rejectsWith = (promise, status, pattern) =>
  assert.rejects(promise, (err) => err instanceof InputError && err.status === status && pattern.test(err.message));

test('http(s) URLs are accepted and normalized', () => {
  assert.equal(parseOptionalUrl(' https://example.com/a b.png ', 'imageUrl'), 'https://example.com/a%20b.png');
  assert.equal(parseOptionalUrl('http://example.com/', 'sourceUrl'), 'http://example.com/');
});

test('other schemes, relative and over-long URLs are refused', () => {
  for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'ftp://example.com/x', '/relative.png', 'not a url']) {
    assert.throws(() => parseOptionalUrl(bad, 'imageUrl'), (e) => e instanceof InputError && /imageUrl must be an http\(s\) URL/.test(e.message), bad);
  }
  const long = `https://example.com/${'a'.repeat(2048)}`;
  assert.throws(() => parseOptionalUrl(long, 'sourceUrl'), /at most 2048/);
});

test('an empty string clears the field; a missing field keeps the existing value', () => {
  assert.equal(parseOptionalUrl('  ', 'imageUrl', 'https://example.com/old.png'), undefined);
  assert.equal(parseOptionalUrl(undefined, 'imageUrl', 'https://example.com/old.png'), 'https://example.com/old.png');
});

test('a body within the limit is parsed', async () => {
  const { req } = request(['{"title":', '"Toast"}']);
  assert.deepEqual(await readJsonBody(req, 1024), { title: 'Toast' });
});

test('a declared Content-Length over the limit is refused before reading', async () => {
  const { req, pulled } = request(['{}'], { 'content-length': '2048' });
  await rejectsWith(readJsonBody(req, 1024), 413, /larger than 1024 bytes/);
  assert.equal(pulled(), 0);
});

test('a streamed body over the limit is refused and the rest is not read', async () => {
  const { req, pulled } = request(['x'.repeat(600), 'x'.repeat(600), 'x'.repeat(600), 'x'.repeat(600)]);
  await rejectsWith(readJsonBody(req, 1024), 413, /larger than 1024 bytes/);
  assert.ok(pulled() < 4, `read ${pulled()} of 4 chunks`);
});

test('empty and malformed bodies are a 400', async () => {
  await rejectsWith(readJsonBody(request([]).req, 1024), 400, /Invalid JSON body/);
  await rejectsWith(readJsonBody(request(['{ nope']).req, 1024), 400, /Invalid JSON body/);
});
