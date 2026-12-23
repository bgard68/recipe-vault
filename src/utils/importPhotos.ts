// Which recipe each picture of a backup file belongs to, once the recipes are in. Pure: nothing is
// sent from here (see useImportPhotos).
import type { Recipe } from '../types/recipe';
import type { PhotosByPlace } from './backupPhotos';
import type { ImportChunk, ImportEntry } from './importPlan';

/** A picture to add to a recipe that is in the list. */
export interface PhotoToAdd {
  recipeId: string;
  /** To name it to the user. */
  title: string;
  /** Checked base64. */
  data: string;
}

/** An import request, and the recipes that the service answered with. */
export interface SavedChunk {
  chunk: ImportChunk;
  recipes: readonly Recipe[];
}

const onlyOne = <T>(found: readonly T[]): T | undefined => (found.length === 1 ? found[0] : undefined);

/**
 * The recipe an entry of the chunk was saved as. The answer is in the order of the request, but a
 * repeated request leaves out what was deleted since. Places then say nothing, and only a title
 * that is there once can tell.
 */
function savedAs({ chunk, recipes }: SavedChunk, index: number): Recipe | undefined {
  if (recipes.length === chunk.length) return recipes[index];
  const { title } = chunk[index];
  if (!onlyOne(chunk.filter((entry) => entry.title === title))) return undefined;
  return onlyOne(recipes.filter((recipe) => recipe.title.trim() === title));
}

/**
 * The pictures for the recipes just imported, and the titles of those whose recipe is not certain. A
 * recipe that already has a picture got it from an earlier try. A picture whose recipe was not
 * imported is in neither: the message about the recipes says what is missing.
 */
export function photosForSaved(
  saved: readonly SavedChunk[],
  photos: PhotosByPlace
): { toAdd: PhotoToAdd[]; unmatched: string[] } {
  const toAdd: PhotoToAdd[] = [];
  const unmatched: string[] = [];
  for (const request of saved) {
    request.chunk.forEach(({ position, title }, index) => {
      const data = photos.get(position);
      if (data === undefined) return;
      const recipe = savedAs(request, index);
      if (!recipe) unmatched.push(title);
      else if (!recipe.photo) toAdd.push({ recipeId: recipe.id, title, data });
    });
  }
  return { toAdd, unmatched };
}

/**
 * The pictures for recipes that the list already had and that have none. With several copies of a
 * recipe, those with a picture are counted off against the file's pictures first, so a list that
 * has every picture of the file gets none.
 */
export function photosForListed(
  repeated: readonly ImportEntry[],
  listedAs: ReadonlyMap<ImportEntry, readonly Recipe[]>,
  photos: PhotosByPlace
): PhotoToAdd[] {
  /** The copies not counted off yet. Copies share one array in listedAs, and so one here. */
  const left = new Map<readonly Recipe[], Recipe[]>();
  return repeated.flatMap((entry) => {
    const data = photos.get(entry.position);
    const copies = listedAs.get(entry);
    if (data === undefined || !copies) return [];
    const open = left.get(copies) ?? [...copies].sort((a, b) => Number(!a.photo) - Number(!b.photo));
    left.set(copies, open);
    const recipe = open.shift();
    return recipe && !recipe.photo ? [{ recipeId: recipe.id, title: entry.title, data }] : [];
  });
}
