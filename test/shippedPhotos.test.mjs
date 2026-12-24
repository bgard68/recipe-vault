// The photos in the project go to everyone who opens the app. Each is a whole picture with only a picture's
// own parts: no place it was taken, no comment, and nothing after its end.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pictureProblem } from './support/pictureFile.ts';

const ASSETS = new URL('../src/assets/', import.meta.url);
const read = (name) => readFileSync(new URL(name, ASSETS));
const SCRIPT = Buffer.from('<script>alert(1)</script>.');

test("every photo in the project is a whole picture with only a picture's parts", () => {
  const names = ['sampleRecipes', 'recipeTypes', 'signIn'].flatMap((folder) =>
    readdirSync(new URL(`${folder}/`, ASSETS)).map((name) => `${folder}/${name}`)
  );
  assert.ok(names.length > 0);
  for (const name of names) assert.equal(pictureProblem(read(name)), null, name);
});

const jpeg = read('sampleRecipes/mexican-chili.jpg');
const webp = read('sampleRecipes/snickerdoodles.webp');

const jpegPart = (marker, content) => Buffer.concat([Buffer.from([0xff, marker, 0, content.length + 2]), content]);
/** The JPEG with one more segment at its start. */
const withSegment = (marker, content) =>
  Buffer.concat([jpeg.subarray(0, 2), jpegPart(marker, content), jpeg.subarray(2)]);

function webpPart(name, content) {
  const head = Buffer.from(`${name}\0\0\0\0`, 'latin1');
  head.writeUInt32LE(content.length, 4);
  return Buffer.concat([head, content]);
}
/** A WebP of these parts, with the length it has. */
function webpOf(...parts) {
  const file = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), ...parts]);
  file.writeUInt32LE(file.length - 8, 4);
  return file;
}
const withPart = (name, content) => webpOf(webp.subarray(12), webpPart(name, content));

const START = jpeg.subarray(0, 2);
const END = jpeg.subarray(-2);
const HEADER_OF_NO_SCAN = Buffer.from([0xff, 0xda, 0, 2]);

for (const [what, file, problem] of [
  ['a web page', Buffer.from('<!doctype html><script>alert(1)</script>'), /no JPEG or WebP/],
  ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), /no JPEG or WebP/],
  ['an empty file', Buffer.alloc(0), /too short/],
  ['a script that starts as a JPEG', Buffer.concat([jpeg.subarray(0, 3), SCRIPT]), /no picture: 3c/],
  ['a script in place of the pixels of a JPEG', Buffer.concat([START, HEADER_OF_NO_SCAN, SCRIPT, END]), /one frame/],
  ['a JPEG with a script in a comment', withSegment(0xfe, SCRIPT), /no picture: fe/],
  ['a JPEG that says where it was taken', withSegment(0xe1, Buffer.from('Exif\0\0GPS')), /no picture: e1/],
  ['a JPEG with a script in its header', withSegment(0xe0, Buffer.concat([Buffer.from('JFIF\0'), SCRIPT])), /no picture: e0/],
  [
    'a JPEG with a script as its color profile',
    withSegment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01'), SCRIPT])),
    /no picture: e2/,
  ],
  ['a JPEG with a script after its end', Buffer.concat([jpeg, SCRIPT]), /follows its end/],
  ['a JPEG that is cut off', jpeg.subarray(0, jpeg.length / 2), /cut off/],
  ['a script in place of the pixels of a WebP', webpOf(webpPart('VP8 ', SCRIPT)), /no picture: "VP8 "/],
  ['a script in place of the lossless pixels of a WebP', webpOf(webpPart('VP8L', SCRIPT)), /no picture: "VP8L"/],
  ['a WebP with a script as its color profile', withPart('ICCP', SCRIPT), /no picture: "ICCP"/],
  ['a WebP that says where it was taken', withPart('EXIF', SCRIPT), /no picture: "EXIF"/],
  ['a WebP with a script after its end', Buffer.concat([webp, SCRIPT]), /length is not/],
  ['a WebP that is cut off', webp.subarray(0, webp.length / 2), /length is not/],
]) {
  test(`${what} would be found among them`, () => {
    assert.match(String(pictureProblem(file)), problem);
  });
}
