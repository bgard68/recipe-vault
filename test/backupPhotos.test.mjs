// The pictures in a backup file: what an export writes, what an import takes from a file that anyone
// may have written, which recipe each picture goes to, and what the user is told.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { INITIAL_RECIPES } from '../src/data/seedRecipes.ts';
import { ApiError, RequestTimeoutError } from '../src/utils/errors.ts';
import {
  backupText,
  MAX_PHOTO_CHARS,
  photoFromBase64,
  photoToBase64,
  readFilePhotos,
} from '../src/utils/backupPhotos.ts';
import { photosForListed, photosForSaved } from '../src/utils/importPhotos.ts';
import { importEntries, readBackupFile } from '../src/utils/importPlan.ts';
import { splitRepeats } from '../src/utils/importRepeats.ts';
import { importedPhotosMessage, progressToAnnounce, readyPhotosMessage } from '../src/utils/photoMessages.ts';
import { collectPhotos, DOWNLOAD_PAUSE_MS, sendPhotos, stopsPhotosToo } from '../src/utils/photoTransfers.ts';
import { PhotoFileError } from '../src/utils/shrinkPhoto.ts';

const [SHAKSHUKA, PASTA, THIRD] = INITIAL_RECIPES;
const PHOTO = '0123456789abcdef';
const DATA = Buffer.from([0xff, 0xd8, 0xff, 1, 2]).toString('base64');
const picture = (fields = {}) => ({ recipe: 0, type: 'image/jpeg', data: DATA, ...fields });
const anywhere = () => true;

const originalError = console.error;
let logged;
beforeEach(() => {
  logged = [];
  console.error = (...args) => logged.push(args);
});
afterEach(() => {
  mock.timers.reset();
  console.error = originalError;
});

test('the file holds the recipes without `photo`, and each picture by the place of its recipe', () => {
  const file = JSON.parse(backupText([SHAKSHUKA, { ...PASTA, photo: PHOTO }], new Map([[1, DATA]])));
  assert.deepEqual(file, {
    version: 2,
    recipes: [SHAKSHUKA, PASTA],
    photos: [{ recipe: 1, type: 'image/jpeg', data: DATA }],
  });
  assert.deepEqual(JSON.parse(backupText([], new Map())), { version: 2, recipes: [], photos: [] });
});

test('older files are still read: a bare list, and an object without photos', () => {
  assert.deepEqual(readBackupFile('[1]'), { recipes: [1], photos: undefined });
  assert.deepEqual(readBackupFile('{"recipes":[2]}'), { recipes: [2], photos: undefined });
  assert.deepEqual(readFilePhotos(undefined, anywhere), { byPlace: new Map(), unusable: 0 });
  assert.deepEqual(readFilePhotos(null, anywhere), { byPlace: new Map(), unusable: 0 });
});

test('a picture survives the way into the file and back, byte for byte', async () => {
  // Longer than one step of the encoder, with every byte value.
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256);
  const data = await photoToBase64(new Blob([bytes]));
  assert.equal(data, Buffer.from(bytes).toString('base64'));
  assert.equal(data.length, MAX_PHOTO_CHARS, 'the largest picture still fits');
  assert.equal(readFilePhotos([picture({ data })], anywhere).unusable, 0);
  const back = photoFromBase64(data);
  assert.equal(back.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await back.arrayBuffer()), bytes);
});

const HOSTILE = {
  'not an object': [null, 7, 'x', [], true],
  'a bad place': [undefined, null, '0', -1, 1.5, 2, 1e9, NaN, '__proto__', {}, [0]].map((recipe) => picture({ recipe })),
  'another type': ['image/png', 'image/svg+xml', 'IMAGE/JPEG', 'image/jpeg;x', '', null, undefined].map((type) => picture({ type })),
  'data that is too long': [picture({ data: 'A'.repeat(MAX_PHOTO_CHARS + 4) })],
  'data that is not base64': [
    '', '=', '====', 'A', 'AAA', 'AAAAA', 'AA=A', 'A===', ' AAA', 'AAA\n', 'AA-_', 'data:image/jpeg;base64,AAAA', 'ÿØÿà',
    7, null, undefined, ['AAAA'], { length: 4 },
  ].map((data) => picture({ data })),
};
for (const [name, entries] of Object.entries(HOSTILE)) {
  test(`a file's picture with ${name} is left out and counted, and the good one beside it stays`, () => {
    for (const entry of entries) {
      const { byPlace, unusable } = readFilePhotos([entry, picture({ recipe: 1 })], (place) => place === 0 || place === 1);
      assert.deepEqual([[...byPlace], unusable], [[[1, DATA]], 1], JSON.stringify(entry)?.slice(0, 80));
    }
  });
}

test('photos that are not a list count as one that cannot be used', () => {
  for (const photos of [{}, 'x', 5, true]) {
    assert.deepEqual(readFilePhotos(photos, anywhere), { byPlace: new Map(), unusable: 1 });
  }
});

test('a second picture for a recipe, one for a recipe that is not imported, and any after the 100th are left out', () => {
  const twice = readFilePhotos([picture(), picture({ data: 'AAAA' })], anywhere);
  assert.deepEqual([[...twice.byPlace], twice.unusable], [[[0, DATA]], 1]);
  assert.equal(readFilePhotos([picture({ recipe: 3 })], (place) => place !== 3).unusable, 1);
  const many = readFilePhotos(Array.from({ length: 103 }, (_, recipe) => picture({ recipe })), anywhere);
  assert.deepEqual([many.byPlace.size, many.unusable, many.byPlace.has(99), many.byPlace.has(100)], [100, 3, true, false]);
});

test('a file with a million bad pictures is read quickly', () => {
  const started = performance.now();
  const { unusable } = readFilePhotos(Array.from({ length: 1_000_000 }, () => picture({ data: '!' })), anywhere);
  assert.equal(unusable, 1_000_000);
  assert.ok(performance.now() - started < 5000);
});

const recipe = (id, title, photo) => ({ ...PASTA, id, title, photo });
const chunkOf = (...titles) => importEntries(titles.map((title) => ({ title })));
const photosAt = (...places) => new Map(places.map((place) => [place, `data${place}`]));
const idsOf = (toAdd) => toAdd.map(({ recipeId, data }) => `${recipeId}:${data}`);

test('pictures go to the recipes by their place in the request, also when titles repeat', () => {
  const chunk = chunkOf('Pie', 'Pie', 'Cake');
  const recipes = [recipe('a', 'Pie'), recipe('b', 'Pie'), recipe('c', 'Cake')];
  const { toAdd, unmatched } = photosForSaved([{ chunk, recipes }], photosAt(1, 2));
  assert.deepEqual([idsOf(toAdd), unmatched], [['b:data1', 'c:data2'], []]);
});

test('the place counts in the file, not in the request', () => {
  const [, , third] = chunkOf('A', 'B', 'C');
  const { toAdd } = photosForSaved([{ chunk: [third], recipes: [recipe('c', 'C')] }], photosAt(0, 2));
  assert.deepEqual(idsOf(toAdd), ['c:data2']);
});

test('when the answer has fewer recipes, only a title that is there once decides, and the rest is reported', () => {
  const chunk = chunkOf('Pie', 'Pie', 'Cake', 'Soup');
  // The second Pie or the first was deleted, and Soup too: no telling which Pie is left.
  const recipes = [recipe('x', 'Pie'), recipe('c', 'Cake')];
  const { toAdd, unmatched } = photosForSaved([{ chunk, recipes }], photosAt(0, 2, 3));
  assert.deepEqual([idsOf(toAdd), unmatched], [['c:data2'], ['Pie', 'Soup']]);
});

test('a recipe that got its picture in an earlier try is not sent it again', () => {
  const { toAdd, unmatched } = photosForSaved([{ chunk: chunkOf('A'), recipes: [recipe('a', 'A', PHOTO)] }], photosAt(0));
  assert.deepEqual([toAdd, unmatched], [[], []]);
});

/** Skipping: which recipes of the list get which of the file's pictures. */
function skip(file, listed, photos) {
  const { repeated, listedAs } = splitRepeats(importEntries(JSON.parse(JSON.stringify(file))), listed);
  return idsOf(photosForListed(repeated, listedAs, photos));
}

test('a recipe still counts as repeated when only its picture differs', () => {
  const listed = [{ ...PASTA, photo: PHOTO }];
  for (const photo of [undefined, PHOTO, 'fedcba9876543210']) {
    assert.equal(splitRepeats(importEntries([{ ...PASTA, photo }]), listed).repeated.length, 1);
  }
});

test('"skip" gives the pictures only to listed recipes that have none', () => {
  const listed = [{ ...SHAKSHUKA, id: 's' }, { ...PASTA, id: 'p', photo: PHOTO }, { ...THIRD, id: 't' }];
  assert.deepEqual(skip([PASTA, SHAKSHUKA, THIRD, { title: 'New' }], listed, photosAt(0, 1, 3)), ['s:data1']);
});

test('several copies of a recipe: each picture goes to one, and those that have one count', () => {
  const copies = (...photos) => photos.map((photo, i) => ({ ...PASTA, id: `p${i}`, photo }));
  const file = [PASTA, PASTA];
  assert.deepEqual(skip(file, copies(undefined, undefined), photosAt(0, 1)), ['p0:data0', 'p1:data1']);
  assert.deepEqual(skip(file, copies(undefined, PHOTO), photosAt(0)), [], 'the list has the one picture already');
  assert.deepEqual(skip(file, copies(undefined, PHOTO), photosAt(0, 1)), ['p0:data1']);
  assert.deepEqual(skip(file, copies(undefined), photosAt(0, 1)), ['p0:data0']);
});

const toSend = (...titles) => titles.map((title) => ({ recipeId: title.toLowerCase(), title, data: DATA }));
const never = () => new AbortController().signal;

test('a refused picture does not hold up the others, and only one that may work later can be tried again', async () => {
  const errors = {
    A: new ApiError('Not a JPEG.', 400),
    B: new ApiError('Changed.', 409),
    C: new PhotoFileError('cannot-open'),
    D: new ApiError('Gone.', 404),
    E: new ApiError('Broken.', 500),
  };
  const done = [];
  const sent = await sendPhotos(
    toSend('A', 'B', 'C', 'D', 'E', 'F'),
    async ({ title }) => {
      if (errors[title]) throw errors[title];
    },
    { signal: never(), onProgress: (n) => done.push(n) }
  );
  assert.deepEqual([sent.added, sent.stoppedBy, done], [1, null, [1, 2, 3, 4, 5, 6]]);
  assert.deepEqual(
    sent.failed.map(({ photo, mayWorkLater }) => [photo.title, mayWorkLater]),
    [['A', false], ['B', true], ['C', false], ['D', false], ['E', true]]
  );
  assert.equal(logged.length, 5);
});

for (const err of [
  new ApiError('Full.', 422),
  new ApiError('Slow down.', 429),
  new ApiError('Down.', 503),
  new TypeError('Failed to fetch'),
  new RequestTimeoutError(30_000, null),
]) {
  test(`${err.status ?? err.name} ends it: the next picture would fail too`, async () => {
    const tried = [];
    const sent = await sendPhotos(
      toSend('A', 'B', 'C'),
      async ({ title }) => {
        tried.push(title);
        if (title === 'B') throw err;
      },
      { signal: never(), onProgress: () => undefined }
    );
    assert.deepEqual(tried, ['A', 'B']);
    assert.equal(sent.stoppedBy, err);
    assert.deepEqual(sent.failed.map(({ photo, mayWorkLater }) => [photo.title, mayWorkLater]), [['B', true], ['C', true]]);
    assert.equal(stopsPhotosToo(err), err.status !== 422, 'a full recipe list still takes pictures');
  });
}

test('stopping leaves the rest to be tried again, and is no error', async () => {
  const stop = new AbortController();
  const sent = await sendPhotos(
    toSend('A', 'B', 'C'),
    async ({ title }) => {
      if (title === 'B') stop.abort();
      stop.signal.throwIfAborted();
    },
    { signal: stop.signal, onProgress: () => undefined }
  );
  assert.deepEqual([sent.added, sent.failed.map(({ photo }) => photo.title)], [1, ['B', 'C']]);
  assert.equal(logged.length, 0);
});

const listedWithPhotos = (count) => Array.from({ length: count }, (_, i) => recipe(`r${i}`, `R${i}`, PHOTO));
const blobOf = (id) => new Blob([id]);
const decoded = (photos) => [...photos].map(([place, data]) => [place, atob(data)]);

test('pictures of an export come from this device first, and the rest one a second', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const done = [];
  const collecting = collectPhotos(
    [...listedWithPhotos(4), recipe('none', 'None')],
    new Map(),
    {
      onDevice: async ({ id }) => {
        asked.push(`device ${id}`);
        return id === 'r2' ? blobOf(id) : null;
      },
      download: async ({ id }) => {
        asked.push(`download ${id}`);
        return blobOf(id);
      },
    },
    { signal: never(), onProgress: (n) => done.push(n) }
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.deepEqual(asked, ['device r0', 'device r1', 'device r2', 'device r3', 'download r0']);
  mock.timers.tick(DOWNLOAD_PAUSE_MS - 1);
  await settle();
  assert.equal(asked.length, 5);
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.at(-1), 'download r1');
  mock.timers.tick(DOWNLOAD_PAUSE_MS);
  const { photos, stoppedBy } = await collecting;
  assert.deepEqual(decoded(photos), [[0, 'r0'], [1, 'r1'], [2, 'r2'], [3, 'r3']], 'in the order of the recipes');
  assert.deepEqual([stoppedBy, done], [null, [1, 2, 3, 4]]);
});

test('trying an export again asks only for what is missing', async () => {
  const have = new Map([[0, btoa('r0')]]);
  const asked = [];
  const { photos } = await collectPhotos(
    listedWithPhotos(2),
    have,
    { onDevice: async () => null, download: async ({ id }) => (asked.push(id), blobOf(id)) },
    { signal: never(), onProgress: () => undefined }
  );
  assert.deepEqual([asked, decoded(photos)], [['r1'], [[0, 'r0'], [1, 'r1']]]);
  assert.equal(have.size, 1, 'the map it was given is not changed');
});

test('a device that cannot be read, or one bad picture, does not end the export', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const options = { signal: never(), onProgress: () => undefined };
  const source = {
    onDevice: async ({ id }) => {
      if (id === 'r0') throw new Error('Damaged.');
      return id === 'r1' ? null : blobOf(id);
    },
    download: async ({ id }) => {
      if (id === 'r0') throw new Error('Cannot be used.');
      return blobOf(id);
    },
  };
  const collecting = collectPhotos(listedWithPhotos(3), new Map(), source, options);
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(DOWNLOAD_PAUSE_MS);
  const { photos, stoppedBy } = await collecting;
  assert.deepEqual([decoded(photos), stoppedBy], [[[1, 'r1'], [2, 'r2']], null]);
});

test('the daily limit ends the export with what it has, and cancelling rejects', async () => {
  const limit = new ApiError('Come back tomorrow.', 429, { retryAfterMs: 3_600_000 });
  const options = { signal: never(), onProgress: () => undefined };
  let downloads = 0;
  const source = {
    onDevice: async () => null,
    download: async () => {
      downloads += 1;
      throw limit;
    },
  };
  const { photos, stoppedBy } = await collectPhotos(listedWithPhotos(3), new Map(), source, options);
  assert.deepEqual([photos.size, stoppedBy, downloads], [0, limit, 1]);

  const cancel = new AbortController();
  const cancelled = collectPhotos(
    listedWithPhotos(3),
    new Map(),
    { ...source, download: async () => (cancel.abort(), blobOf('x')) },
    { ...options, signal: cancel.signal }
  );
  await assert.rejects(cancelled, { name: 'AbortError' });
});

const nothing = { recipesText: 'Imported 40 recipes', added: 0, notAdded: [], unusable: 0, stoppedBy: null };

test('the message after an import says what became of the pictures, and says nothing without any', () => {
  assert.equal(importedPhotosMessage(nothing), 'Imported 40 recipes');
  assert.equal(importedPhotosMessage({ ...nothing, added: 1 }), 'Imported 40 recipes. 1 photo added.');
  assert.equal(
    importedPhotosMessage({ ...nothing, added: 37, notAdded: ['A', 'B', 'C'] }),
    'Imported 40 recipes. 37 photos added. 3 photos were not added: "A", "B", "C".'
  );
  assert.equal(
    importedPhotosMessage({ ...nothing, recipesText: null, notAdded: ['A', 'B', 'C', 'D', 'y'.repeat(200)], unusable: 2 }),
    '5 photos were not added: "A", "B", "C" and 2 more. 2 photos in the file could not be used.'
  );
  assert.equal(importedPhotosMessage({ ...nothing, recipesText: null, notAdded: ['y'.repeat(200)] }).includes('y'.repeat(41)), false);
});

test('the message gives the reason in plain words, and none when the user stopped it', () => {
  const why = (stoppedBy) => importedPhotosMessage({ ...nothing, notAdded: ['A'], stoppedBy }).split('"A". ')[1];
  assert.equal(why(new ApiError('Whatever.', 422)), 'There is no room for more: 100 recipes can have a photo of their own.');
  assert.equal(why(new TypeError('Failed to fetch')), 'The recipe service could not be reached.');
  assert.equal(why(new ApiError('The daily limit is used up', 429)), 'The daily limit is used up.');
  assert.equal(why(new DOMException('Stopped', 'AbortError')), undefined);
});

test('an export says how many pictures are ready', () => {
  assert.equal(readyPhotosMessage(97, 100, null), '97 of 100 photos are ready.');
  assert.equal(readyPhotosMessage(0, 1, new TypeError('x')), '0 of 1 photo is ready. The recipe service could not be reached.');
  assert.equal(readyPhotosMessage(100, 100, null), 'All 100 photos are ready. Save the file now.');
});

test('a screen reader hears the progress a few times, not at every picture', () => {
  const heard = new Set(Array.from({ length: 101 }, (_, done) => progressToAnnounce(done, 100)));
  assert.deepEqual([...heard], ['0 of 100 photos', '25 of 100 photos', '50 of 100 photos', '75 of 100 photos', '100 of 100 photos']);
});
