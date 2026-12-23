// Pictures kept in this browser, in its Cache Storage: the pictures of a signed-in account, so that they
// are not downloaded again, and, apart from them, those of the demo and the local preview, which are kept
// nowhere else. Cache Storage and not localStorage, whose few megabytes the recipes need.
//
// It can be missing (a page without https) or refused (some private windows). An account's pictures are
// then kept in memory until the page is closed. The demo's cannot be kept, and saving one says so.
import type { Recipe } from '../types/recipe';
import { isDomException, reportError } from '../utils/errors';
import { MAX_PHOTOS, PHOTO_TYPE } from '../utils/photoFormat';
import { BrowserStorageError, STORAGE_BLOCKED, STORAGE_FULL } from './browserStorage';

const ACCOUNT_CACHE = 'recipe-vault.photos.v1';
const LOCAL_CACHE = 'recipe-vault.local-photos.v1';

/** Only a name: nothing is ever requested from it. A cache's keys have to be web addresses. */
const KEY_ORIGIN = 'https://recipe-vault.invalid';

/** With the recipe too, so that two recipes with the same picture each have their own. */
export interface PhotoKey {
  userId: string;
  recipeId: string;
  photo: string;
}

/** Which of a user's pictures to remove. Without a recipe, all of them. */
export interface PhotosToRemove {
  userId: string;
  recipeIds?: readonly string[];
  /** The one to leave: the recipe's picture now. */
  except?: string;
}

const address = (...parts: string[]) => `${KEY_ORIGIN}/${parts.map(encodeURIComponent).join('/')}`;
const keyOf = ({ userId, recipeId, photo }: PhotoKey) => address(userId, recipeId, photo);

/** Tells of a key whether it is one of those to remove. */
function chosenBy({ userId, recipeIds, except }: PhotosToRemove): (key: string) => boolean {
  const starts = recipeIds ? recipeIds.map((id) => `${address(userId, id)}/`) : [`${address(userId)}/`];
  return (key) => starts.some((start) => key.startsWith(start)) && (except === undefined || !key.endsWith(`/${except}`));
}

async function removeFrom(cache: Cache, isChosen: (key: string) => boolean): Promise<void> {
  for (const { url } of await cache.keys()) {
    if (isChosen(url)) await cache.delete(url);
  }
}

const asResponse = (jpeg: Blob) => new Response(jpeg, { headers: { 'Content-Type': PHOTO_TYPE } });

/** Null when this browser has no such storage. Otherwise rejects as the browser does. */
async function openCache(name: string): Promise<Cache | null> {
  return typeof caches === 'undefined' ? null : await caches.open(name);
}

// ---- The pictures of an account ----

/** Those that Cache Storage did not take, oldest first. */
const inMemory = new Map<string, Blob>();

function keepInMemory(key: string, jpeg: Blob): void {
  inMemory.set(key, jpeg);
  for (const oldest of inMemory.keys()) {
    if (inMemory.size <= MAX_PHOTOS) return;
    inMemory.delete(oldest);
  }
}

/** The picture if it is kept on this device, else null. */
export async function keptPhoto(which: PhotoKey): Promise<Blob | null> {
  const key = keyOf(which);
  const remembered = inMemory.get(key);
  if (remembered) return remembered;
  try {
    const found = await (await openCache(ACCOUNT_CACHE))?.match(key);
    return found ? await found.blob() : null;
  } catch (err) {
    // open() and match() reject with a DOMException when the browser refuses this storage or its data
    // is damaged. Not kept, then: the API has the picture. Anything else is a bug and is rethrown.
    if (!(err instanceof DOMException)) throw err;
    return null;
  }
}

/** Keeps a picture on this device, unless the session it was read in has ended by then. */
export async function keepPhoto(which: PhotoKey, jpeg: Blob, isSessionCurrent: () => boolean): Promise<void> {
  const key = keyOf(which);
  let cache: Cache | null = null;
  try {
    cache = await openCache(ACCOUNT_CACHE);
    if (!isSessionCurrent()) return;
    await cache?.put(key, asResponse(jpeg));
  } catch (err) {
    // As above, and put() rejects with a QuotaExceededError when the storage is full. The picture is in
    // the account all the same, so nothing is lost and there is nothing to tell the user.
    if (!(err instanceof DOMException)) throw err;
    cache = null;
  }
  // A sign-out while it was being written has emptied the storage already.
  if (!isSessionCurrent()) await cache?.delete(key);
  else if (!cache) keepInMemory(key, jpeg);
}

/** Never rejects: what the user asked for is done in the account, whatever this device does with its copy. */
async function dropKept(isChosen: (key: string) => boolean): Promise<void> {
  for (const key of [...inMemory.keys()]) {
    if (isChosen(key)) inMemory.delete(key);
  }
  try {
    const cache = await openCache(ACCOUNT_CACHE);
    if (cache) await removeFrom(cache, isChosen);
  } catch (err) {
    // As in forgetKeptPhotos.
    if (!isDomException(err, 'SecurityError')) reportError('Remove old photos from this device', err);
  }
}

/** Removes the copies of pictures that were replaced or removed, or whose recipe was. */
export async function dropKeptPhotos(which: PhotosToRemove): Promise<void> {
  await dropKept(chosenBy(which));
}

/** Removes the copies that no recipe of the user's whole list has: it was changed or deleted elsewhere. */
export async function keepOnlyPhotosOf(userId: string, recipes: readonly Pick<Recipe, 'id' | 'photo'>[]): Promise<void> {
  const current = new Set(recipes.flatMap(({ id, photo }) => (photo ? [keyOf({ userId, recipeId: id, photo })] : [])));
  const isOfUser = chosenBy({ userId });
  await dropKept((key) => isOfUser(key) && !current.has(key));
}

/**
 * Removes every account's pictures from this device: at each sign-out, and when the app starts signed out,
 * because a tab that was only closed signed nobody out. Never rejects, since it must not stop a sign-out.
 */
export async function forgetKeptPhotos(): Promise<void> {
  inMemory.clear();
  if (typeof caches === 'undefined') return;
  try {
    await caches.delete(ACCOUNT_CACHE);
  } catch (err) {
    // A DOMException when the browser refuses this storage, and then it holds nothing. All that can be
    // done about anything else is to log it: nobody waits for this.
    if (!isDomException(err, 'SecurityError')) reportError('Remove the photos from this device', err);
  }
}

// ---- The pictures of the demo and the local preview ----

/** Runs `use` on the storage; one that is missing, refused or full throws a BrowserStorageError. */
async function withLocalCache<T>(use: (cache: Cache) => Promise<T>): Promise<T> {
  try {
    const cache = await openCache(LOCAL_CACHE);
    if (!cache) throw new BrowserStorageError(STORAGE_BLOCKED, null);
    return await use(cache);
  } catch (err) {
    if (isDomException(err, 'QuotaExceededError')) throw new BrowserStorageError(STORAGE_FULL, err);
    if (isDomException(err, 'SecurityError')) throw new BrowserStorageError(STORAGE_BLOCKED, err);
    throw err;
  }
}

export async function readLocalPhoto(which: PhotoKey): Promise<Blob | null> {
  return await withLocalCache(async (cache) => {
    const found = await cache.match(keyOf(which));
    return found ? await found.blob() : null;
  });
}

export async function writeLocalPhoto(which: PhotoKey, jpeg: Blob): Promise<void> {
  await withLocalCache((cache) => cache.put(keyOf(which), asResponse(jpeg)));
}

/** Removes the pictures. A browser without this storage has none, which is fine. */
export async function removeLocalPhotos(which: PhotosToRemove): Promise<void> {
  if (typeof caches === 'undefined') return;
  await withLocalCache((cache) => removeFrom(cache, chosenBy(which)));
}
