// shrinkPhoto: what counts as a picture, what is sent to the canvas, and how small the result is. The
// decoder and the canvas are fakes here; e2e/photos.spec.ts uses the browser's own.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_PICTURE_FILE_BYTES, PhotoFileError, shrinkPhoto } from '../src/utils/shrinkPhoto.ts';
import { jpegOf } from './support/photos.mjs';

const characters = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const fileOf = (start, options) => new Blob([characters(start.padEnd(40, '\0'))], options);

/** Opens every picture as one of this size, whose JPEG at each size and quality has `bytesFor` bytes. */
function fakeTools({ width = 4000, height = 3000, bytesFor = () => 50_000, type = 'image/jpeg' } = {}) {
  const opened = [];
  const drawn = [];
  return {
    opened,
    drawn,
    open: async (picture, use) => {
      opened.push(picture.type);
      return await use({
        width,
        height,
        toJpeg: async (w, h, quality) => {
          drawn.push([w, h, quality]);
          return new Blob([new Uint8Array(bytesFor(w, quality))], { type });
        },
      });
    },
  };
}

const NOT_A_PICTURE = "That file isn't a picture we can use. Choose a JPG, PNG or WebP.";
const TOO_BIG = 'This picture is too big. Choose one under 20 MB.';
const CANNOT_OPEN = "We couldn't open this picture. Try another one.";

for (const [name, start, type] of [
  ['a JPEG', '\xff\xd8\xff\xe0', 'image/jpeg'],
  ['a PNG', '\x89PNG\r\n\x1a\n', 'image/png'],
  ['a WebP', 'RIFF\x10\x00\x00\x00WEBP', 'image/webp'],
  ['an iPhone HEIC', '\x00\x00\x00\x18ftypheic', 'image/heic'],
]) {
  test(`${name} is opened as what its bytes say, whatever the file claims`, async () => {
    const tools = fakeTools();
    const jpeg = await shrinkPhoto(fileOf(start, { type: 'text/html' }), tools);
    assert.deepEqual(tools.opened, [type]);
    assert.equal(jpeg.type, 'image/jpeg');
  });
}

for (const [name, content] of [
  ['an SVG', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
  ['an SVG after an XML header', '<?xml version="1.0"?><svg onload="alert(1)"/>'],
  ['a web page', '<!doctype html><script>alert(1)</script>'],
  ['a video in the same container as a HEIC', '\x00\x00\x00\x18ftypisom'],
  ['a sound in the same container as a WebP', 'RIFF\x10\x00\x00\x00WAVE'],
  ['an empty file', ''],
]) {
  test(`${name} that calls itself a picture is refused before anything opens it`, async () => {
    const tools = fakeTools();
    const file = new Blob(content ? [characters(content)] : [], { type: 'image/png' });
    await assert.rejects(shrinkPhoto(file, tools), { name: 'PhotoFileError', reason: 'not-a-picture', message: NOT_A_PICTURE });
    assert.deepEqual(tools.opened, []);
  });
}

test('a picture over 20 MB is refused before anything opens it, and one of exactly 20 MB is not', async () => {
  const tools = fakeTools();
  await assert.rejects(shrinkPhoto(jpegOf(1, MAX_PICTURE_FILE_BYTES + 1), tools), { reason: 'too-big', message: TOO_BIG });
  assert.deepEqual(tools.opened, []);
  await shrinkPhoto(jpegOf(1, MAX_PICTURE_FILE_BYTES), tools);
});

test('a big picture becomes 960 px on its longest side, and keeps its shape', async () => {
  const wide = fakeTools({ width: 4000, height: 3000 });
  await shrinkPhoto(jpegOf(), wide);
  assert.deepEqual(wide.drawn, [[960, 720, 0.85]]);
  const tall = fakeTools({ width: 1000, height: 5000 });
  await shrinkPhoto(jpegOf(), tall);
  assert.deepEqual(tall.drawn, [[192, 960, 0.85]]);
});

test('a small picture is not made bigger, and no side becomes nothing', async () => {
  const small = fakeTools({ width: 200, height: 100 });
  await shrinkPhoto(jpegOf(), small);
  assert.deepEqual(small.drawn, [[200, 100, 0.85]]);
  const line = fakeTools({ width: 9000, height: 1 });
  await shrinkPhoto(jpegOf(), line);
  assert.deepEqual(line.drawn, [[960, 1, 0.85]]);
});

test('quality goes down first, then the size, until it is at most 100,000 bytes', async () => {
  const tools = fakeTools({ bytesFor: (width, quality) => (width === 800 && quality < 0.8 ? 100_000 : 100_001) });
  const jpeg = await shrinkPhoto(jpegOf(), tools);
  assert.equal(jpeg.size, 100_000);
  assert.deepEqual(tools.drawn.at(-1), [800, 600, 0.77]);
  assert.deepEqual(tools.drawn.slice(0, 5).map(([width]) => width), [960, 960, 960, 960, 960]);
});

for (const [name, options] of [
  ['that is never small enough', { bytesFor: () => 100_001 }],
  ['of no size', { width: 0, height: 0 }],
  ['in a browser that writes a PNG in place of a JPEG', { type: 'image/png' }],
]) {
  test(`a picture ${name} cannot be used`, async () => {
    await assert.rejects(shrinkPhoto(jpegOf(), fakeTools(options)), { reason: 'cannot-open', message: CANNOT_OPEN });
  });
}

test('a picture the browser cannot decode is a problem of the file; any other error is not hidden', async () => {
  const failing = (error) => ({ open: () => Promise.reject(error) });
  const damaged = new DOMException('The source image cannot be decoded.', 'EncodingError');
  await assert.rejects(
    shrinkPhoto(jpegOf(), failing(damaged)),
    (err) => err instanceof PhotoFileError && err.reason === 'cannot-open' && err.cause === damaged
  );
  await assert.rejects(shrinkPhoto(jpegOf(), failing(new TypeError('a bug'))), { name: 'TypeError', message: 'a bug' });
});
