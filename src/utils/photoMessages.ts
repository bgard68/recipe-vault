// What the user is told about the pictures of a backup, on the way out and on the way in. Pure text.
import { ApiError, errorMessage, isDomException } from './errors';
import { sentence, shortTitle } from './importMessage';
import { MAX_PHOTOS } from './photoFormat';

/** When a file is refused before it is read (MAX_BACKUP_BYTES). */
export const BACKUP_TOO_BIG =
  'Nothing was imported: that file is over 64 MB. Choose a file you saved with the Export button.';

const NAMED_TITLES = 3;

export const photosText = (count: number) => `${count} photo${count === 1 ? '' : 's'}`;
const were = (count: number) => (count === 1 ? 'was' : 'were');

/** Why the rest was not tried, as a sentence. Empty when nothing stopped it, or the user did. */
function reasonFor(stoppedBy: unknown): string {
  if (stoppedBy === null || isDomException(stoppedBy, 'AbortError')) return '';
  if (stoppedBy instanceof ApiError && stoppedBy.status === 422) {
    return `There is no room for more: ${MAX_PHOTOS} recipes can have a photo of their own.`;
  }
  // The browser's own words for a lost connection ("Failed to fetch") say little.
  if (stoppedBy instanceof TypeError) return 'The recipe service could not be reached.';
  return sentence(errorMessage(stoppedBy, 'Something went wrong'));
}

/** Titles from the file: untrusted, so they are only ever shown as text. */
function namesOf(titles: readonly string[]): string {
  const names = titles.slice(0, NAMED_TITLES).map((title) => `"${shortTitle(title)}"`);
  const others = titles.length - names.length;
  return names.join(', ') + (others > 0 ? ` and ${others} more` : '');
}

/** How the pictures of an import ended. */
export interface ImportedPhotos {
  /** What became of the recipes; null when the file brought only pictures. */
  recipesText: string | null;
  added: number;
  /** The recipes whose picture was not added. */
  notAdded: readonly string[];
  /** Pictures of the file left out because something about them is wrong. */
  unusable: number;
  stoppedBy: unknown;
}

/** The message at the end of an import. Without pictures it is the one about the recipes, unchanged. */
export function importedPhotosMessage({ recipesText, added, notAdded, unusable, stoppedBy }: ImportedPhotos): string {
  const about: string[] = [];
  if (added > 0) about.push(`${photosText(added)} added.`);
  if (notAdded.length > 0) {
    about.push(`${photosText(notAdded.length)} ${were(notAdded.length)} not added: ${namesOf(notAdded)}.`);
    about.push(reasonFor(stoppedBy));
  }
  if (unusable > 0) about.push(`${photosText(unusable)} in the file could not be used.`);
  if (recipesText === null) return about.filter(Boolean).join(' ');
  return about.length === 0 ? recipesText : [sentence(recipesText), ...about].filter(Boolean).join(' ');
}

/** Before "Save file": what the file will hold. */
export function readyPhotosMessage(ready: number, total: number, stoppedBy: unknown): string {
  if (ready === total) {
    return total === 1 ? 'Your photo is ready. Save the file now.' : `All ${total} photos are ready. Save the file now.`;
  }
  const are = total === 1 ? 'is' : 'are';
  return [`${ready} of ${photosText(total)} ${are} ready.`, reasonFor(stoppedBy)].filter(Boolean).join(' ');
}

/** How many times a screen reader is told how far it is, the end not counted. */
const ANNOUNCEMENTS = 4;

/**
 * For a screen reader: changes only at every quarter. The count on screen changes with each picture,
 * and read out each time it would never stop.
 */
export function progressToAnnounce(done: number, total: number): string {
  const reached = Math.floor(((done / total) * ANNOUNCEMENTS)) / ANNOUNCEMENTS;
  return `${Math.floor(reached * total)} of ${photosText(total)}`;
}
