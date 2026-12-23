// A recipe's own picture over HTTP, and the copies kept on this device. photosApi.ts picks this or
// photosLocal.ts.
import type { Recipe } from '../types/recipe';
import { createLimiter } from '../utils/limiter';
import { isJpeg, isPhotoId, MAX_PHOTO_BYTES, PHOTO_TYPE, photoIdOf } from '../utils/photoFormat';
import { API_BASE_URL } from './apiBaseUrl';
import {
  authenticatedFetch,
  authenticatedFetchBlob,
  type AuthenticatedFetchDependencies,
  type AuthenticatedRequestOptions,
} from './authenticatedFetch';
import { getApiBearerToken } from './authEntra';
import { captureApiSession, getCurrentSession } from './authSessionStore';
import { dropKeptPhotos, keepPhoto, keptPhoto } from './photoStore';
import type { VersionedRecipe } from './recipeResults';

const DEFAULT_DEPENDENCIES: AuthenticatedFetchDependencies = { getToken: getApiBearerToken };
let dependencies = DEFAULT_DEPENDENCIES;

/** Test seam only, as replaceApiDependenciesForTests in recipesHttp.ts. Returns the undo. */
export function replacePhotoDependenciesForTests(deps: AuthenticatedFetchDependencies): () => void {
  dependencies = deps;
  return () => {
    dependencies = DEFAULT_DEPENDENCIES;
  };
}

/**
 * The longest Retry-After an upload waits out: the whole one-minute window of the API's rate limit for
 * them (30 a minute). An import with many pictures uses it up.
 */
const PUT_MAX_RETRY_AFTER_MS = 60_000;

/** One upload at a time, so that a waiting one does not use up the rate limit of the others. */
const upload = createLimiter(1);

const photoUrl = (recipeId: string) => `${API_BASE_URL}/api/recipes/${encodeURIComponent(recipeId)}/photo`;

export async function httpPutPhoto(recipeId: string, jpeg: Blob, signal?: AbortSignal): Promise<VersionedRecipe> {
  // Of the session the upload was asked for in, not of the one that is current when its turn comes.
  const isSessionCurrent = captureApiSession();
  const userId = getCurrentSession()?.userId;
  const init: RequestInit = { method: 'PUT', body: jpeg, headers: { 'Content-Type': PHOTO_TYPE } };
  const options: AuthenticatedRequestOptions = { signal, isSessionCurrent, maxRetryAfterMs: PUT_MAX_RETRY_AFTER_MS };
  const { body: recipe, etag } = await upload(
    () => authenticatedFetch<Recipe>(photoUrl(recipeId), init, options, dependencies),
    signal
  );
  // Without it nothing shows the picture, so the user must not be told that it is saved.
  if (!isPhotoId(recipe.photo)) throw new Error('The recipe service did not confirm that the photo was saved.');
  // Kept only when these are the bytes the API stored, because what is kept also goes into the next backup.
  // They are for a picture that the API has cleaned before: a duplicated recipe's, or one from a backup. A
  // new one from the canvas never matches, because the API takes out its JFIF and color profile segments;
  // it is downloaded when it is shown.
  if (userId !== undefined) {
    const which = { userId, recipeId, photo: recipe.photo };
    if ((await photoIdOf(jpeg)) === recipe.photo) await keepPhoto(which, jpeg, isSessionCurrent);
    await dropKeptPhotos({ userId, recipeIds: [recipeId], except: recipe.photo });
  }
  return { recipe, etag };
}

/** The picture an answer's ETag names; undefined when it names none. */
const namedBy = (etag: string | null) => [etag?.slice(1, -1)].find(isPhotoId);

export async function httpGetPhoto(recipeId: string, photo: string, signal?: AbortSignal): Promise<Blob> {
  const isSessionCurrent = captureApiSession();
  const userId = getCurrentSession()?.userId;
  const kept = userId === undefined ? null : await keptPhoto({ userId, recipeId, photo });
  signal?.throwIfAborted();
  if (kept) return kept;
  const { body, etag } = await authenticatedFetchBlob(
    photoUrl(recipeId),
    { method: 'GET' },
    { signal, isSessionCurrent },
    dependencies
  );
  if (body.size > MAX_PHOTO_BYTES || !(await isJpeg(body))) {
    throw new Error('The recipe service gave a photo that cannot be used.');
  }
  const jpeg = body.slice(0, body.size, PHOTO_TYPE);
  // The picture may have been replaced elsewhere since the list was read: it is kept as what it is.
  const received = namedBy(etag);
  if (userId !== undefined && received) {
    await keepPhoto({ userId, recipeId, photo: received }, jpeg, isSessionCurrent);
    await dropKeptPhotos({ userId, recipeIds: [recipeId], except: received });
  }
  return jpeg;
}

export async function httpDeletePhoto(recipeId: string, signal?: AbortSignal): Promise<VersionedRecipe> {
  const userId = getCurrentSession()?.userId;
  const { body: recipe, etag } = await authenticatedFetch<Recipe>(
    photoUrl(recipeId),
    { method: 'DELETE' },
    { signal },
    dependencies
  );
  if (userId !== undefined) await dropKeptPhotos({ userId, recipeIds: [recipeId] });
  return { recipe, etag };
}
