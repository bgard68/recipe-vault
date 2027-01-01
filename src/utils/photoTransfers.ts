// Moves pictures one at a time: those of a backup file to the service, and those of the list into a
// new backup. One that fails is left out and the rest go on, unless the rest would fail as well.
import { BrowserStorageError } from '../api/browserStorage';
import { abortableSleep } from '../api/fetchWithRetry';
import type { Recipe } from '../types/recipe';
import { photoToBase64, type PhotosByPlace } from './backupPhotos';
import { ApiError, reportError, RequestTimeoutError, SessionChangedError, SignInNotRenewedError } from './errors';
import type { PhotoToAdd } from './importPhotos';
import { PhotoFileError } from './shrinkPhoto';

/** Between two downloads. */
export const DOWNLOAD_PAUSE_MS = 1000;

/** Refusals of the picture itself, or of its recipe: the same one would be refused again. */
const REFUSED = new Set([400, 404, 413, 415]);

const isRefused = (err: unknown) => err instanceof PhotoFileError || (err instanceof ApiError && REFUSED.has(err.status));

/** Answers about the account or the service, not about one picture. 422: there is no room for more. */
const NOT_ABOUT_ONE_PHOTO = new Set([401, 403, 422, 429, 502, 503, 504]);

/** True when the next picture would fail the same way, after as many retries as this one had. */
function wouldRepeat(err: unknown): boolean {
  if (err instanceof ApiError) return NOT_ABOUT_ONE_PHOTO.has(err.status);
  return (
    // fetch rejects with a TypeError when the connection fails.
    err instanceof TypeError ||
    err instanceof RequestTimeoutError ||
    err instanceof SessionChangedError ||
    err instanceof SignInNotRenewedError ||
    err instanceof BrowserStorageError
  );
}

/**
 * True when what stopped the recipes of an import would stop its pictures too. Not a 422: there is no
 * room for more recipes then, and those that are in can still have their pictures.
 */
export const stopsPhotosToo = (err: unknown) => wouldRepeat(err) && !(err instanceof ApiError && err.status === 422);

interface TransferOptions {
  signal: AbortSignal;
  /** Called with how many pictures are done. */
  onProgress: (done: number) => void;
}

export interface FailedPhoto {
  photo: PhotoToAdd;
  /** False when the picture itself was refused. */
  mayWorkLater: boolean;
}

export interface SentPhotos {
  added: number;
  failed: FailedPhoto[];
  /** The error that ended it before every picture had its turn; null when none did. */
  stoppedBy: unknown;
}

/**
 * Sends the pictures one after another. `add` sends one, and puts the changed recipe in the list; one that
 * it leaves out counts neither as added nor as failed. When the signal aborts, those not sent by then
 * count as failed.
 */
export async function sendPhotos(
  photos: readonly PhotoToAdd[],
  add: (photo: PhotoToAdd) => Promise<'leftOut' | void>,
  { signal, onProgress }: TransferOptions
): Promise<SentPhotos> {
  const result: SentPhotos = { added: 0, failed: [], stoppedBy: null };
  for (const [index, photo] of photos.entries()) {
    try {
      signal.throwIfAborted();
      if ((await add(photo)) !== 'leftOut') result.added += 1;
    } catch (err) {
      // An abort is the user's own wish, not an error to report.
      if (!signal.aborted) reportError('Add a photo from a backup', err);
      if (signal.aborted || wouldRepeat(err)) {
        result.failed.push(...photos.slice(index).map((left) => ({ photo: left, mayWorkLater: true })));
        result.stoppedBy = err;
        return result;
      }
      result.failed.push({ photo, mayWorkLater: !isRefused(err) });
    }
    onProgress(index + 1);
  }
  return result;
}

/** Where an export gets the pictures. */
export interface PhotoSource {
  /** The picture as this device has it, or null. */
  onDevice: (recipe: Recipe) => Promise<Blob | null>;
  download: (recipe: Recipe, signal: AbortSignal) => Promise<Blob>;
}

export interface CollectedPhotos {
  photos: PhotosByPlace;
  /** The error that ended it before every picture had its turn; null when none did. */
  stoppedBy: unknown;
}

/**
 * Adds to `photos` the pictures of `recipes` that it does not hold yet, by place: first those on this
 * device, then the others from the service, one a second. What is missing afterwards has failed.
 * Rejects when the signal aborts.
 */
export async function collectPhotos(
  recipes: readonly Recipe[],
  photos: PhotosByPlace,
  { onDevice, download }: PhotoSource,
  { signal, onProgress }: TransferOptions
): Promise<CollectedPhotos> {
  const found = new Map(photos);
  const keep = async (place: number, photo: Blob) => {
    found.set(place, await photoToBase64(photo));
    onProgress(found.size);
  };

  const toDownload: [number, Recipe][] = [];
  for (const [place, recipe] of recipes.entries()) {
    if (!recipe.photo || found.has(place)) continue;
    signal.throwIfAborted();
    try {
      const photo = await onDevice(recipe);
      if (photo) await keep(place, photo);
      else toDownload.push([place, recipe]);
    } catch (err) {
      // The browser refuses its storage, or its data is damaged: as if the picture were not here. In the
      // demo, asking for it below then fails with the reason to show.
      reportError('Read a photo on this device', err);
      toDownload.push([place, recipe]);
    }
  }

  let stoppedBy: unknown = null;
  for (const [index, [place, recipe]] of toDownload.entries()) {
    if (index > 0) await abortableSleep(DOWNLOAD_PAUSE_MS, signal);
    try {
      await keep(place, await download(recipe, signal));
    } catch (err) {
      // Cancelled: nobody wants the rest.
      if (signal.aborted) throw err;
      reportError('Export a photo', err);
      if (wouldRepeat(err)) {
        stoppedBy = err;
        break;
      }
    }
  }
  signal.throwIfAborted();
  // In the order of the recipes, whichever way each one came.
  return { photos: new Map([...found].sort(([a], [b]) => a - b)), stoppedBy };
}
