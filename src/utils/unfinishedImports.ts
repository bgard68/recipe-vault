// Imports that have begun and are not known to be complete. Importing such a file again must repeat
// exactly the same requests, because their keys are what stops the server from saving a recipe
// twice. So it is not compared with the list again: that by now holds the part already saved.
import type { PhotoToAdd } from './importPhotos';
import type { ImportPlan } from './importPlan';

/** The server forgets a key after this long (IdempotencyRecord.Retention). */
export const KEYS_LAST_MS = 24 * 60 * 60_000;

/** What the user chose to import from a file. */
export interface ImportJob {
  plan: ImportPlan;
  /** Recipes left out because the list already had them. */
  skipped: number;
  /** The file's photos for those of them that have none. */
  forListed: PhotoToAdd[];
}

interface Begun {
  text: string;
  userId: string | undefined;
  startedAt: number;
  job: ImportJob;
}

export function createUnfinishedImports() {
  let begun: Begun[] = [];
  const isSame = (one: Begun, text: string, userId: string | undefined) => one.userId === userId && one.text === text;

  /** The job this user began with exactly this file, while the server still knows its keys. */
  const find = (text: string, userId: string | undefined): ImportJob | null => {
    begun = begun.filter(({ startedAt }) => Date.now() - startedAt < KEYS_LAST_MS);
    return begun.find((one) => isSame(one, text, userId))?.job ?? null;
  };

  const begin = (text: string, userId: string | undefined, job: ImportJob) => {
    begun.push({ text, userId, startedAt: Date.now(), job });
  };

  const finish = (text: string, userId: string | undefined) => {
    begun = begun.filter((one) => !isSame(one, text, userId));
  };

  /** Forgets every import, as after all recipes were deleted. */
  const reset = () => {
    begun = [];
  };

  return { find, begin, finish, reset };
}
