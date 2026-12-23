// A recipe's own picture in the demo and the local preview: the same operations as photosHttp.ts, with
// the picture in this browser's Cache Storage and its name in the recipe, in localStorage.
import { ApiError, reportError, SessionChangedError } from '../utils/errors';
import { MAX_PHOTOS, photoIdOf } from '../utils/photoFormat';
import { captureApiSession } from './authSessionStore';
import { readLocalPhoto, removeLocalPhotos, writeLocalPhoto } from './photoStore';
import type { VersionedRecipe } from './recipeResults';
import { currentLocalUserId, localGetRecipe, localLoadRecipes, localSetPhoto } from './recipesLocal';

/** Removes pictures that no recipe shows any more. A failure leaves only bytes behind, so it is logged. */
export async function clearOutLocalPhotos(which: Parameters<typeof removeLocalPhotos>[0]): Promise<void> {
  try {
    await removeLocalPhotos(which);
  } catch (err) {
    // Whatever it is, what the user asked for is done: the recipe was saved, reset or deleted.
    reportError('Remove old photos from this browser', err);
  }
}

/** Throws a 404 ApiError for a recipe that is gone, and a 422 for the 101st picture, as the API does. */
export async function localPutPhoto(recipeId: string, jpeg: Blob, signal?: AbortSignal): Promise<VersionedRecipe> {
  const isSessionCurrent = captureApiSession();
  const userId = currentLocalUserId();
  const { recipe } = localGetRecipe(recipeId);
  if (!recipe.photo && localLoadRecipes().filter((r) => r.photo).length >= MAX_PHOTOS) {
    throw new ApiError(`You can have ${MAX_PHOTOS} recipes with a photo of your own.`, 422);
  }
  const photo = await photoIdOf(jpeg);
  signal?.throwIfAborted();
  // The picture first: a recipe must never name one that is not there.
  await writeLocalPhoto({ userId, recipeId, photo }, jpeg);
  try {
    // From here to the change nothing is awaited, so the user cannot leave the demo in between.
    if (!isSessionCurrent()) throw new SessionChangedError(false);
    const saved = localSetPhoto(recipeId, photo);
    await clearOutLocalPhotos({ userId, recipeIds: [recipeId], except: photo });
    return saved;
  } catch (err) {
    // The recipe does not name it, so nothing would ever remove it.
    if (recipe.photo !== photo) await clearOutLocalPhotos({ userId, recipeIds: [recipeId], except: recipe.photo });
    throw err;
  }
}

export async function localGetPhoto(recipeId: string, photo: string): Promise<Blob> {
  const jpeg = await readLocalPhoto({ userId: currentLocalUserId(), recipeId, photo });
  // A browser that needs the room can throw this storage away, and keep localStorage.
  if (!jpeg) throw new ApiError('This photo is no longer in this browser.', 404);
  return jpeg;
}

export async function localDeletePhoto(recipeId: string): Promise<VersionedRecipe> {
  const userId = currentLocalUserId();
  const saved = localSetPhoto(recipeId, undefined);
  await clearOutLocalPhotos({ userId, recipeIds: [recipeId] });
  return saved;
}
