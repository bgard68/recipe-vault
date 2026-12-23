// The user's own pictures of their recipes. Each call goes to the API (photosHttp.ts) or, in the demo
// and the local preview without an API, to this browser's Cache Storage (photosLocal.ts). The session
// says which, not a parameter as in recipesApi.ts: a recipe card shows a picture, and knows no storage
// mode.
import type { Recipe } from '../types/recipe';
import { ApiError, SessionChangedError } from '../utils/errors';
import { isJpeg, MAX_PHOTO_BYTES } from '../utils/photoFormat';
import { captureApiSession, getCurrentSession } from './authSessionStore';
import { httpDeletePhoto, httpGetPhoto, httpPutPhoto } from './photosHttp';
import { localDeletePhoto, localGetPhoto, localPutPhoto } from './photosLocal';
import type { VersionedRecipe } from './recipeResults';

export { replacePhotoDependenciesForTests } from './photosHttp';

const isLocal = () => getCurrentSession()?.storage === 'browser-local';

/**
 * Uploads a clean JPEG (at most 100,000 bytes, 960 px) as the recipe's picture, as shrinkPhoto makes
 * it. The recipe comes back with its new `photo` and its new version: record that version, or the next
 * save of the recipe is refused (412). Uploads are sent one at a time, however many are asked for.
 */
export async function putPhoto(recipeId: string, jpeg: Blob, signal?: AbortSignal): Promise<VersionedRecipe> {
  const isSessionCurrent = captureApiSession();
  // The API's own answers, given before anything is sent, and for the demo the only check there is.
  if (jpeg.size > MAX_PHOTO_BYTES) throw new ApiError('This photo is too big.', 413);
  if (!(await isJpeg(jpeg))) throw new ApiError('This photo is not a JPEG.', 415);
  // Below, the session of now is taken for the one it was asked for in, and says where it goes.
  if (!isSessionCurrent()) throw new SessionChangedError(false);
  return isLocal() ? await localPutPhoto(recipeId, jpeg, signal) : await httpPutPhoto(recipeId, jpeg, signal);
}

/**
 * The picture of a recipe that has one: from this device if it is kept here, else from the API. Throws a
 * 404 ApiError when there is none.
 */
export async function getPhoto(recipe: Pick<Recipe, 'id' | 'photo'>, signal?: AbortSignal): Promise<Blob> {
  const { id, photo } = recipe;
  if (!photo) throw new ApiError('This recipe has no photo.', 404);
  return isLocal() ? await localGetPhoto(id, photo) : await httpGetPhoto(id, photo, signal);
}

/** Removes it. Also fine when there was none. The version that comes back is to be recorded, as after putPhoto. */
export async function deletePhoto(recipeId: string, signal?: AbortSignal): Promise<VersionedRecipe> {
  return isLocal() ? await localDeletePhoto(recipeId) : await httpDeletePhoto(recipeId, signal);
}
