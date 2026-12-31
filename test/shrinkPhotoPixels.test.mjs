// shrinkPhoto with its own way of opening a picture: one with too many pixels is refused after the browser
// has read its size, and before it decodes or draws it, which is what stops the tab. The <img> is a fake.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { MAX_CAMERA_PIXELS, MAX_OTHER_PIXELS, shrinkPhoto } from '../src/utils/shrinkPhoto.ts';

const JPEG = '\xff\xd8\xff\xe0';
const HEIC = '\x00\x00\x00\x18ftypheic';
const PNG = '\x89PNG\r\n\x1a\n';
const GIF = 'GIF89a';
const WEBP = 'RIFF\x10\x00\x00\x00WEBP';
const BMP = 'BM';
const AVIF = '\x00\x00\x00\x18ftypavif';
const fileOf = (start) => new Blob([Uint8Array.from(start.padEnd(40, '\0'), (c) => c.charCodeAt(0))]);

const realImage = globalThis.Image;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
let decodes;
let openUrls;

/** An <img> that reads this size from any file, or fails to load when there is none. */
function pictureOf(size) {
  globalThis.Image = class {
    naturalWidth = 0;
    naturalHeight = 0;
    set src(_url) {
      queueMicrotask(() => {
        if (!size) return this.onerror?.();
        [this.naturalWidth, this.naturalHeight] = size;
        this.onload?.();
      });
    }
    async decode() {
      decodes += 1;
      // Far enough: what comes after is the canvas, which shrinkPhoto.test.mjs covers.
      throw new DOMException('Stopped by the test.', 'EncodingError');
    }
  };
}

beforeEach(() => {
  decodes = 0;
  openUrls = 0;
  URL.createObjectURL = () => `blob:test/${(openUrls += 1)}`;
  URL.revokeObjectURL = () => (openUrls -= 1);
});
afterEach(() => {
  globalThis.Image = realImage;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

const TOO_MANY = {
  name: 'PhotoFileError',
  reason: 'too-many-pixels',
  message: 'This picture is too large to open. Choose one with a smaller width and height.',
};

for (const [name, start, max] of [
  ['JPEG', JPEG, MAX_CAMERA_PIXELS],
  ['HEIC', HEIC, MAX_CAMERA_PIXELS],
  ['PNG', PNG, MAX_OTHER_PIXELS],
  ['GIF', GIF, MAX_OTHER_PIXELS],
  ['WebP', WEBP, MAX_OTHER_PIXELS],
  ['BMP', BMP, MAX_OTHER_PIXELS],
  ['AVIF', AVIF, MAX_OTHER_PIXELS],
]) {
  test(`a ${name} with one row of pixels too many is never decoded, and one at the limit is`, async () => {
    pictureOf([10_000, max / 10_000 + 1]);
    await assert.rejects(shrinkPhoto(fileOf(start)), TOO_MANY);
    assert.equal(decodes, 0);
    assert.equal(openUrls, 0, 'the picture is let go of');
    pictureOf([10_000, max / 10_000]);
    await assert.rejects(shrinkPhoto(fileOf(start)), { reason: 'cannot-open' });
    assert.equal(decodes, 1);
  });
}

test('the photo of a 200-megapixel phone is opened, and the 31 KB PNG that froze the tab is not', async () => {
  pictureOf([16_384, 12_288]);
  await assert.rejects(shrinkPhoto(fileOf(JPEG)), { reason: 'cannot-open' });
  assert.equal(decodes, 1);
  pictureOf([16_000, 16_000]);
  await assert.rejects(shrinkPhoto(fileOf(PNG)), TOO_MANY);
  assert.equal(decodes, 1);
});

test('a picture that does not load, as a damaged one, is a problem of the file', async () => {
  pictureOf(null);
  await assert.rejects(shrinkPhoto(fileOf(PNG)), {
    reason: 'cannot-open',
    message: "We couldn't open this picture. Try another one.",
  });
  assert.equal(decodes, 0);
  assert.equal(openUrls, 0);
});
