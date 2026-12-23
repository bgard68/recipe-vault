// What the app and the API agree on about a recipe's own picture (server/, the photo routes).

/** The most bytes a picture may have when it is sent. */
export const MAX_PHOTO_BYTES = 100_000;

/** The longest side of a picture that is sent, in pixels. */
export const MAX_PHOTO_SIDE = 960;

/** How many recipes of one user can have a picture. */
export const MAX_PHOTOS = 100;

export const PHOTO_TYPE = 'image/jpeg';

const PHOTO_ID = /^[0-9a-f]{16}$/;

/** Whether this is what the API puts in a recipe's `photo`: the start of the picture's SHA-256. */
export function isPhotoId(value: unknown): value is string {
  return typeof value === 'string' && PHOTO_ID.test(value);
}

const startsWith = (bytes: Uint8Array, start: readonly number[]) => start.every((byte, i) => bytes[i] === byte);

/** Whether the bytes begin as a JPEG does. What a file says about itself is not asked. */
export async function isJpeg(picture: Blob): Promise<boolean> {
  return startsWith(new Uint8Array(await picture.slice(0, 3).arrayBuffer()), [0xff, 0xd8, 0xff]);
}

/** The `photo` of a picture that the API does not store: made here as the API makes it. */
export async function photoIdOf(jpeg: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await jpeg.arrayBuffer()));
  return Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
