// Undo of a delete in the demo and the local preview. They have no list of deleted recipes: the last one
// deleted in this tab is held in memory, with its picture, until it is put back, another one is deleted, all
// are deleted, or the page or the session ends (useDeletedRecipes' reset). Nothing here sends a request.
import type { DeletedRecipe, RestoredRecipe } from '../types/deletedRecipe';
import type { Recipe } from '../types/recipe';
import { ApiError, reportError, SessionChangedError } from '../utils/errors';
import { makeId } from '../utils/format';
import { MAX_PHOTOS } from '../utils/photoFormat';
import { captureApiSession } from './authSessionStore';
import { RestoreRefusedError } from './deletedRecipesApi';
import { clearOutLocalPhotos } from './photosLocal';
import { readLocalPhoto, writeLocalPhoto } from './photoStore';
import {
  currentLocalUserId,
  localDeleteRecipe,
  localGetRecipe,
  localGivenCopy,
  localHasRecipe,
  localLoadRecipes,
  localPutBackRecipe,
} from './recipesLocal';

interface HeldRecipe {
  deletedId: string;
  userId: string;
  isSessionCurrent: () => boolean;
  recipe: Recipe;
  /** Its picture; null when it had none, or none that could be read. */
  jpeg: Blob | null;
  /** See localGivenCopy. */
  given: string | undefined;
  /** The undo that is running: a second click gets its answer, not a second recipe. */
  undoing: Promise<RestoredRecipe> | null;
}

let held: HeldRecipe | null = null;

/** After all recipes were deleted, or the session ended: what is held is not to come back, nor to stay in memory. */
export function forgetLocalUndo(): void {
  held = null;
}

async function pictureOf(userId: string, { id, photo }: Recipe): Promise<Blob | null> {
  if (!photo) return null;
  try {
    return await readLocalPhoto({ userId, recipeId: id, photo });
  } catch (err) {
    // The browser refuses its storage for pictures, now or always. The recipe is deleted as the user asked,
    // and can still be put back, without the picture.
    reportError('Keep the photo of a deleted recipe', err);
    return null;
  }
}

/** Deletes the recipe and its picture from this browser. A 404 ApiError when it is gone already. */
export async function deleteLocalForUndo(id: string): Promise<DeletedRecipe> {
  const isSessionCurrent = captureApiSession();
  const userId = currentLocalUserId();
  // Nothing is awaited between reading and deleting, so what is held is what was deleted.
  const { recipe } = localGetRecipe(id);
  const given = localGivenCopy(id);
  localDeleteRecipe(id);
  const mine: HeldRecipe = {
    deletedId: makeId('deleted'),
    userId,
    isSessionCurrent,
    recipe,
    jpeg: null,
    given,
    undoing: null,
  };
  held = mine;
  // Its picture is stored apart from it here.
  mine.jpeg = await pictureOf(userId, recipe);
  await clearOutLocalPhotos({ userId, recipeIds: [id] });
  return { deletedId: mine.deletedId, recipeId: id };
}

async function putBack({ userId, isSessionCurrent, recipe, jpeg, given }: HeldRecipe): Promise<RestoredRecipe> {
  if (!isSessionCurrent()) throw new SessionChangedError(false);
  if (jpeg && localLoadRecipes().filter((r) => r.photo).length >= MAX_PHOTOS) {
    throw new RestoreRefusedError(`You can have ${MAX_PHOTOS} recipes with a photo of your own.`, 'photos');
  }
  // The samples were restored meanwhile, for example: then it comes back beside the one that has its ID.
  const newId = localHasRecipe(recipe.id);
  const id = newId ? makeId('recipe') : recipe.id;
  // Without the picture the recipe must not name one.
  const back: Recipe = { ...recipe, id, photo: jpeg ? recipe.photo : undefined };
  try {
    // The picture first: a recipe must never name one that is not there.
    if (jpeg && back.photo) await writeLocalPhoto({ userId, recipeId: id, photo: back.photo }, jpeg);
    if (!isSessionCurrent()) throw new SessionChangedError(false);
    // Under a new ID it is a recipe of the visitor's own, and follows no public one.
    localPutBackRecipe(back, newId ? undefined : given);
  } catch (err) {
    // No recipe names the picture now, unless another tab has put this one back: that one's stays.
    if (isSessionCurrent()) {
      const except = localLoadRecipes().find((r) => r.id === id)?.photo;
      await clearOutLocalPhotos({ userId, recipeIds: [id], except });
    } else {
      await clearOutLocalPhotos({ userId, recipeIds: [id] });
    }
    throw err;
  }
  return { recipe: back, etag: null, newId };
}

/**
 * Puts the recipe back with its picture, under its old ID unless that is taken. When it fails, for a full
 * storage above all, the recipe stays held, so it can be tried again. A 404 ApiError when it is not held.
 */
export async function undoLocalDelete({ deletedId }: DeletedRecipe): Promise<RestoredRecipe> {
  const mine = held;
  if (mine?.deletedId !== deletedId) throw new ApiError('This recipe can no longer be put back.', 404);
  mine.undoing ??= putBack(mine);
  try {
    const restored = await mine.undoing;
    // Another recipe may have been deleted meanwhile, and that one is held now.
    if (held === mine) held = null;
    return restored;
  } finally {
    mine.undoing = null;
  }
}
