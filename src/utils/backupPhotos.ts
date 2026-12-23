// The pictures in a backup file: how an export writes them, and how an import reads them back. The
// file is untrusted: a picture that does not fit is left out and counted, and never costs a recipe.
import type { Recipe } from '../types/recipe';
import { MAX_PHOTO_BYTES, MAX_PHOTOS, PHOTO_TYPE } from './photoFormat';

export const BACKUP_VERSION = 2;

/** An import refuses a bigger file before reading it. */
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

/** The largest picture as base64, which writes 3 bytes as 4 characters. */
export const MAX_PHOTO_CHARS = 4 * Math.ceil(MAX_PHOTO_BYTES / 3);

/** Base64 pictures by the place of their recipe in the file. */
export type PhotosByPlace = ReadonlyMap<number, string>;

/**
 * The backup file. A recipe's `photo` only names a picture stored on the server, so it is left out:
 * the picture itself is in `photos`, by the place of its recipe.
 */
export function backupText(recipes: readonly Recipe[], photos: PhotosByPlace): string {
  return JSON.stringify(
    {
      version: BACKUP_VERSION,
      // JSON.stringify leaves out a field that is undefined.
      recipes: recipes.map((recipe) => ({ ...recipe, photo: undefined })),
      photos: [...photos].map(([recipe, data]) => ({ recipe, type: PHOTO_TYPE, data })),
    },
    null,
    2
  );
}

/** What an import can use of a file's pictures. */
export interface FilePhotos {
  byPlace: PhotosByPlace;
  /** How many were left out because something about them is wrong. */
  unusable: number;
}

/** One kind of character and then a check of the length: linear, however long the text. */
const isBase64 = (text: string) => text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text);

/** The entry's place and data, or null when it is not a picture that an import can use. */
function usable(entry: unknown): { recipe: number; data: string } | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const { recipe, type, data } = entry as Record<string, unknown>;
  if (typeof recipe !== 'number' || type !== PHOTO_TYPE || typeof data !== 'string') return null;
  return data.length <= MAX_PHOTO_CHARS && isBase64(data) ? { recipe, data } : null;
}

/**
 * Reads the `photos` of a backup file. `hasRecipe` tells whether the file has a recipe to import at
 * that place. Whether the data is a picture at all is not checked here: the API judges that.
 */
export function readFilePhotos(photos: unknown, hasRecipe: (place: number) => boolean): FilePhotos {
  if (photos === undefined || photos === null) return { byPlace: new Map(), unusable: 0 };
  if (!Array.isArray(photos)) return { byPlace: new Map(), unusable: 1 };
  const byPlace = new Map<number, string>();
  let unusable = 0;
  for (const entry of photos as unknown[]) {
    // No more than an account can hold.
    const photo = byPlace.size < MAX_PHOTOS ? usable(entry) : null;
    if (photo && hasRecipe(photo.recipe) && !byPlace.has(photo.recipe)) byPlace.set(photo.recipe, photo.data);
    else unusable += 1;
  }
  return { byPlace, unusable };
}

/** Base64 that readFilePhotos has checked, as a picture to send. */
export function photoFromBase64(data: string): Blob {
  return new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: PHOTO_TYPE });
}

/** Fewer than the arguments a browser allows in one call. */
const BYTES_PER_CALL = 8192;

export async function photoToBase64(photo: Blob): Promise<string> {
  const bytes = new Uint8Array(await photo.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += BYTES_PER_CALL) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BYTES_PER_CALL));
  }
  return btoa(binary);
}
