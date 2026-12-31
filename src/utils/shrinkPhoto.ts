// Makes any picture the browser can open small enough to keep with a recipe. The file is untrusted: it is
// only ever decoded as a picture and drawn on a canvas, and what leaves here is a new JPEG of those pixels.
// So nothing else that was in the file, such as where it was taken, goes any further.
import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, PHOTO_TYPE } from './photoFormat.ts';

/** The biggest file that is opened. */
export const MAX_PICTURE_FILE_BYTES = 20 * 1024 * 1024;

/**
 * The most pixels a picture may have. A file of a few KB can hold hundreds of millions of them, and
 * drawing those stops the whole tab. Camera photos get room for a 200-megapixel phone (16,384 x 12,288).
 * The other types are slower to draw, and a real photo of 50 megapixels in one of them is rare.
 */
export const MAX_CAMERA_PIXELS = 210_000_000;
export const MAX_OTHER_PIXELS = 50_000_000;

/** What phones and cameras write. */
const CAMERA_TYPES: readonly string[] = [PHOTO_TYPE, 'image/heic', 'image/heif'];

/** Why a file could not become a photo. */
export type PhotoFileProblem = 'not-a-picture' | 'too-big' | 'too-many-pixels' | 'cannot-open';

const MESSAGES: Record<PhotoFileProblem, string> = {
  'not-a-picture': "That file isn't a picture we can use. Choose a JPG, PNG or WebP.",
  'too-big': 'This picture is too big. Choose one under 20 MB.',
  'too-many-pixels': 'This picture is too large to open. Choose one with a smaller width and height.',
  'cannot-open': "We couldn't open this picture. Try another one.",
};

/** The file cannot be used. `reason` says why, and the message says it to the user. */
export class PhotoFileError extends Error {
  readonly reason: PhotoFileProblem;
  // Declared here because the project's lib is ES2020, whose Error type has no `cause`.
  readonly cause: unknown;

  constructor(reason: PhotoFileProblem, cause?: unknown) {
    super(MESSAGES[reason]);
    this.name = 'PhotoFileError';
    this.reason = reason;
    this.cause = cause;
  }
}

/** A picture that was opened, upright: its size is the one it is seen in. */
export interface OpenedPicture {
  width: number;
  height: number;
  /** The picture at this size on white, as a JPEG. Null when the browser could not make one. */
  toJpeg: (width: number, height: number, quality: number) => Promise<Blob | null>;
}

/** Replaceable for tests; production uses the browser's own decoder and canvas. */
export interface PictureTools {
  /** Opens the picture for as long as `use` runs. Rejects when it cannot be opened. */
  open: <T>(picture: Blob, use: (opened: OpenedPicture) => Promise<T>) => Promise<T>;
}

/** The first bytes, one character each, so that they can be compared with text. */
async function firstCharacters(file: Blob): Promise<string> {
  try {
    return String.fromCharCode(...new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  } catch (err) {
    // Reading rejects with a DOMException when the file was moved or deleted after it was chosen, or its
    // disk is gone. Anything else is a bug and is rethrown.
    if (err instanceof DOMException) throw new PhotoFileError('cannot-open', err);
    throw err;
  }
}

/** ISO media files that hold a still picture: AVIF, and the HEIC of an iPhone. */
const STILL_PICTURE_BRANDS: Readonly<Record<string, string>> = {
  avif: 'image/avif',
  heic: 'image/heic',
  heix: 'image/heic',
  heim: 'image/heic',
  heis: 'image/heic',
  mif1: 'image/heif',
};

/**
 * The type of picture its first bytes say it is, or null. Neither the file's name nor the type it came
 * with is asked. An SVG has no such bytes: it is a document, not a picture, and so is refused.
 */
function pictureType(start: string): string | null {
  if (start.startsWith('\xff\xd8\xff')) return PHOTO_TYPE;
  if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (start.startsWith('RIFF') && start.startsWith('WEBP', 8)) return 'image/webp';
  if (start.startsWith('GIF8')) return 'image/gif';
  if (start.startsWith('BM')) return 'image/bmp';
  if (start.startsWith('ftyp', 4)) return STILL_PICTURE_BRANDS[start.slice(8, 12)] ?? null;
  return null;
}

/**
 * Settles once the picture has loaded, after which its size is known, or when the browser cannot read it.
 * Call it before the picture gets its address, which is set where the <img> is made, so that CodeQL can
 * see that it is a picture, and not an element that could run what an address holds.
 */
function loaded(image: HTMLImageElement): Promise<void> {
  return new Promise((resolve, reject) => {
    image.onload = () => resolve();
    // The event does not say why. The same error as decode() gives for a damaged picture.
    image.onerror = () => reject(new DOMException('The picture could not be loaded.', 'EncodingError'));
  });
}

/**
 * An <img> and not createImageBitmap, because every supported browser turns an <img> upright by itself,
 * from the orientation a phone wrote in the file. The size is checked between load and decode: loading
 * reads the size of every type of picture, and only decoding and drawing take time for each pixel.
 */
async function openInBrowser<T>(picture: Blob, use: (opened: OpenedPicture) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(picture);
  try {
    const image = new Image();
    const loading = loaded(image);
    image.src = url;
    await loading;
    const maxPixels = CAMERA_TYPES.includes(picture.type) ? MAX_CAMERA_PIXELS : MAX_OTHER_PIXELS;
    if (image.naturalWidth * image.naturalHeight > maxPixels) throw new PhotoFileError('too-many-pixels');
    await image.decode();
    return await use({
      width: image.naturalWidth,
      height: image.naturalHeight,
      toJpeg: (width, height, quality) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) return Promise.resolve(null);
        // A JPEG has no transparency: what is see-through would be black.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, width, height);
        return new Promise((resolve) => canvas.toBlob(resolve, PHOTO_TYPE, quality));
      },
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

const BROWSER_TOOLS: PictureTools = { open: openInBrowser };

/** Tried in this order: a little less quality hardly shows, fewer pixels do. */
const SIDES = [MAX_PHOTO_SIDE, 800, 640, 480, 320];
const QUALITIES = [0.85, 0.77, 0.69, 0.6, 0.5];

/** The first JPEG that is small enough. Null when the browser makes none, or no size is enough. */
async function smallJpeg({ width, height, toJpeg }: OpenedPicture): Promise<Blob | null> {
  const longest = Math.max(width, height);
  // Never made bigger than it is, and a small picture is not tried twice in its own size.
  const sides = new Set(SIDES.map((side) => Math.min(side, longest)));
  for (const side of sides) {
    const size = (length: number) => Math.max(1, Math.round((length * side) / longest));
    for (const quality of QUALITIES) {
      const jpeg = await toJpeg(size(width), size(height), quality);
      // A browser that cannot write a JPEG gives a PNG instead.
      if (jpeg?.type !== PHOTO_TYPE) return null;
      if (jpeg.size <= MAX_PHOTO_BYTES) return jpeg;
    }
  }
  return null;
}

/**
 * The picture as a JPEG of at most 960 px and 100,000 bytes, upright, with white where it was
 * see-through. Throws a PhotoFileError when the file is not a picture, is over 20 MB, has too many pixels
 * or cannot be opened; its message can be shown as it is.
 */
export async function shrinkPhoto(file: Blob, tools: PictureTools = BROWSER_TOOLS): Promise<Blob> {
  const type = pictureType(await firstCharacters(file));
  if (type === null) throw new PhotoFileError('not-a-picture');
  if (file.size > MAX_PICTURE_FILE_BYTES) throw new PhotoFileError('too-big');
  let jpeg: Blob | null;
  try {
    jpeg = await tools.open(file.slice(0, file.size, type), async (opened) =>
      opened.width > 0 && opened.height > 0 ? await smallJpeg(opened) : null
    );
  } catch (err) {
    // Loading and decode() reject with an EncodingError when the file is damaged, or is of a type this
    // browser does not know, as HEIC is to most. Anything else is a bug and is rethrown.
    if (err instanceof DOMException) throw new PhotoFileError('cannot-open', err);
    throw err;
  }
  if (jpeg === null) throw new PhotoFileError('cannot-open');
  return jpeg;
}
