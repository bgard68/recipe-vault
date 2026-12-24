// Saving a recipe's own picture, which is a request of its own after the recipe's. The recipe is safe by
// then, so a failure here is one of the picture alone, and is told as that.
import { BrowserStorageError } from '../api/browserStorage';
import type { VersionedRecipe } from '../api/recipesApi';
import type { Recipe, StorageMode } from '../types/recipe';
import { ApiError, isAlreadyGone, reportError, SessionChangedError } from '../utils/errors';
import type { RecipeMutationsApi } from './recipeMutationContext';

/** What the recipe form does to the picture. Nothing at all when it is left as it is. */
export type PhotoChange = { kind: 'set'; jpeg: Blob } | { kind: 'remove' };

/** Names the form's own button. "Create Recipe" could be feared to make a second recipe. */
function failureMessage(change: PhotoChange, cause: unknown, isNew: boolean): string {
  const again = isNew ? 'Create Recipe again' : 'Save Changes again';
  const noSecond = isNew ? " It won't create a duplicate." : '';
  if (change.kind === 'remove') {
    return `Your recipe is saved, but the old photo is still there. Press ${again}.${noSecond}`;
  }
  return isNoRoom(cause)
    ? `Your recipe is saved, but there's no room for its photo. Remove the photo, then press ${again}.${noSecond}`
    : `Your recipe is saved, but the photo isn't. Press ${again}, or remove the photo.${noSecond}`;
}

interface PhotoFailure {
  cause: unknown;
  /** The change may have been made all the same, now or later: see isUnclear. */
  unclear: boolean;
  /** The recipe as it was stored after an unclear failure; null when that is not known. */
  latest: VersionedRecipe | null;
}

/** The recipe was saved, its picture was not. The message is for the recipe form. */
export class PhotoNotSavedError extends Error {
  // Declared here because the project's lib is ES2020, whose Error type has no `cause`.
  readonly cause: unknown;
  readonly unclear: boolean;
  readonly latest: VersionedRecipe | null;

  constructor(message: string, { cause, unclear, latest }: PhotoFailure) {
    super(message);
    this.name = 'PhotoNotSavedError';
    this.cause = cause;
    this.unclear = unclear;
    this.latest = latest;
  }
}

/** The API's answer to the 101st picture. */
export const isNoRoom = (err: unknown) => err instanceof ApiError && err.status === 422;

/** The API will never take this picture for this recipe: it is damaged, too big, no JPEG, or the 101st. */
const isRefused = (err: unknown) => err instanceof ApiError && [400, 413, 415, 422].includes(err.status);

/**
 * True unless the change was certainly not made. After a timeout, a lost connection or a 503 it may have
 * been, with the answer lost: the recipe then has a new version, and perhaps the picture.
 */
const isUnclear = (err: unknown) => !isRefused(err) && !(err instanceof BrowserStorageError);

/** Where the picture belongs. */
interface PhotoTarget {
  storageMode: StorageMode;
  /** Whether the session is still the one the recipe was saved in. */
  isCurrent: () => boolean;
}

/** The recipe as it is now, or null when it cannot be read either. Rejects when it was deleted (404). */
async function readAgain(
  api: Pick<RecipeMutationsApi, 'getRecipe'>,
  recipeId: string,
  { storageMode, isCurrent }: PhotoTarget
): Promise<VersionedRecipe | null> {
  // Or it would be read as the next user's.
  if (!isCurrent()) return null;
  try {
    return await api.getRecipe(recipeId, storageMode);
  } catch (err) {
    if (isAlreadyGone(err)) throw err;
    // Whatever kept the picture's answer away can keep this one away too. The user is told about the
    // picture, which is what matters to them, so this is only logged.
    reportError('Read the recipe after its photo failed', err);
    return null;
  }
}

/**
 * Makes the change to a recipe that is saved already. Every failure is a PhotoNotSavedError, but for a
 * recipe that was deleted elsewhere meanwhile (a 404 ApiError): no picture can be saved with it. When the
 * answer was lost, but the recipe shows that the change was made, that is no failure.
 */
export async function savePhotoChange(
  api: Pick<RecipeMutationsApi, 'putPhoto' | 'deletePhoto' | 'getRecipe'>,
  { id, photo: before }: Recipe,
  change: PhotoChange,
  /** `isNew`: the form is for a new recipe, not for an edit. */
  { isNew, ...target }: PhotoTarget & { isNew: boolean }
): Promise<VersionedRecipe> {
  try {
    return change.kind === 'set' ? await api.putPhoto(id, change.jpeg) : await api.deletePhoto(id);
  } catch (cause) {
    if (isAlreadyGone(cause)) throw cause;
    const unclear = isUnclear(cause);
    const latest = unclear ? await readAgain(api, id, target) : null;
    const now = latest?.recipe.photo;
    if (latest && (change.kind === 'set' ? now && now !== before : !now)) return latest;
    throw new PhotoNotSavedError(failureMessage(change, cause, isNew), { cause, unclear, latest });
  }
}

/** A copy of a recipe whose picture is still to be copied, or could not be. */
export type CopiedPhoto =
  | { outcome: 'copied'; copy: VersionedRecipe }
  /** Trying again may help. `unclear` and `latest`, of the copy, are as in PhotoFailure. */
  | { outcome: 'failed'; error: unknown; unclear: boolean; latest: VersionedRecipe | null }
  /** The API does not take the picture, so trying again cannot help. */
  | { outcome: 'refused'; error: unknown }
  /** The copy was deleted meanwhile. */
  | { outcome: 'copy-gone'; error: unknown }
  /** The original's picture cannot be found any more, so trying again cannot help. */
  | { outcome: 'picture-gone'; error: unknown };

/** Gives the copy the picture of the original. Never rejects: the copy is saved either way. */
export async function copyPhoto(
  api: Pick<RecipeMutationsApi, 'getPhoto' | 'putPhoto' | 'getRecipe'>,
  original: Recipe,
  copyId: string,
  target: PhotoTarget
): Promise<CopiedPhoto> {
  let jpeg: Blob;
  try {
    jpeg = await api.getPhoto(original);
  } catch (error) {
    // Not swallowed, here or below: the caller logs it and tells the user.
    if (isAlreadyGone(error)) return { outcome: 'picture-gone', error };
    return { outcome: 'failed', error, unclear: false, latest: null };
  }
  // Or the picture would be sent as the next user's.
  if (!target.isCurrent()) {
    return { outcome: 'failed', error: new SessionChangedError(false), unclear: false, latest: null };
  }
  try {
    return { outcome: 'copied', copy: await api.putPhoto(copyId, jpeg) };
  } catch (error) {
    if (isAlreadyGone(error)) return { outcome: 'copy-gone', error };
    if (isRefused(error)) return { outcome: 'refused', error };
    const unclear = isUnclear(error);
    let latest: VersionedRecipe | null;
    try {
      latest = unclear ? await readAgain(api, copyId, target) : null;
    } catch (gone) {
      return { outcome: 'copy-gone', error: gone };
    }
    // Its answer was lost, but the picture is there.
    if (latest?.recipe.photo) return { outcome: 'copied', copy: latest };
    return { outcome: 'failed', error, unclear, latest };
  }
}
