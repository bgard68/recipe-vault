// What the user is told about deleted recipes: before a delete, in Recently deleted, and when one is put back.
import { isAnswerUnusable, isRestoreUnclear, RestoreRefusedError } from '../api/deletedRecipesApi';
import type { DeletedRecipeEntry, RestoreLimit } from '../types/deletedRecipe';
import { addDays, dayOf } from './calendarDays';
import { ApiError, requestErrorMessage } from './errors';
import { mayHaveBeenSaved, sentence } from './importMessage';

/** Under the question before a recipe is deleted. `canOnlyUndo`: the demo and the local preview keep no list. */
export const deleteNote = (canOnlyUndo: boolean): string =>
  canOnlyUndo
    ? 'You can undo this right after.'
    : 'You can put it back for 30 days. Links you shared to it stop working.';

/**
 * The note for a recipe of the site's owner. `place`: whether the demo shows it, and in place of which of the
 * app's recipes; null while that is not known, and then nothing is said of it.
 */
export function deleteNoteInDemo(note: string, place: { inDemo: boolean; builtInId?: string } | null): string {
  if (!place?.inDemo) return note;
  return `${note} ${place.builtInId === undefined ? 'It also leaves the demo.' : "The demo then shows the app's own version again."}`;
}

export const KEPT_FOR ='Recipes you delete stay here for 30 days. When the list is full, the oldest go first.';
export const LIST_FULL = 'This list is full. The next recipe you delete removes the oldest one here.';
export const NOTHING_DELETED = 'Nothing deleted in the last 30 days.';
export const ALL_DELETED = 'Recently deleted is empty.';
export const NO_WAY_BACK = 'This cannot be undone.';

export const removeQuestion = (title: string): string => `Delete “${title}” forever?`;
export const removeAllQuestion = (count: number): string => `Delete all ${count} recipes here forever?`;

export const restoredText = (title: string, newId: boolean): string =>
  newId ? `“${title}” is back, beside the one you already have.` : `“${title}” is back in your recipes.`;
export const removedText = (title: string): string => `“${title}” is deleted forever.`;
export const goneText = (title: string): string =>
  `“${title}” is no longer here. It was put back or removed on another device.`;

/** "Deleted yesterday · 29 days left". The day is the user's own; the days left are the API's count. */
export function whenDeletedText(
  { deletedAt, daysLeft }: Pick<DeletedRecipeEntry, 'deletedAt' | 'daysLeft'>,
  now: Date,
  locale: string | undefined
): string {
  const moment = new Date(deletedAt);
  const today = dayOf(now);
  let when = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' }).format(moment);
  if (dayOf(moment) === today) when = 'today';
  else if (dayOf(moment) === addDays(today, -1)) when = 'yesterday';
  return `Deleted ${when} · ${daysLeft === 1 ? 'last day' : `${daysLeft} days left`}`;
}

const LIMIT_REASONS: Record<RestoreLimit, string> = {
  recipes: 'You have 1,000 recipes, the most there can be. Delete one first.',
  storage: 'There is no room for it. Delete a few recipes first.',
  photos: '100 of your recipes have a photo, the most there can be. Remove a photo first.',
};
const RESTORE_UNCLEAR = 'We do not know if it worked. Try again: it cannot be put back twice.';

const reason = (err: unknown): string => sentence(requestErrorMessage(err, 'Something went wrong'));

/** It was put back or removed elsewhere meanwhile, so its row is out of date. */
export const isGoneElsewhere = (err: unknown): boolean =>
  err instanceof ApiError && [404, 409, 412].includes(err.status);

/** Why a recipe was not put back. When nobody knows whether it was, this is all there is to say. */
export function restoreProblem(err: unknown): string {
  if (err instanceof RestoreRefusedError) return LIMIT_REASONS[err.limit];
  if (isAnswerUnusable(err)) return RESTORE_UNCLEAR;
  return isRestoreUnclear(err) ? `We do not know if it worked. ${reason(err)}` : reason(err);
}

/**
 * The whole message after a failed restore, for Recently deleted and for Undo. `notDone` is how it starts when
 * the recipe is certainly not back; it is left out when nobody knows. Ask isGoneElsewhere first.
 */
export const restoreFailedText = (err: unknown, notDone: string): string =>
  isRestoreUnclear(err) ? restoreProblem(err) : `${notDone} ${restoreProblem(err)}`;

export const notRemovedText = (err: unknown): string =>
  `${mayHaveBeenSaved(err) ? 'We do not know if it is deleted.' : 'Not deleted.'} ${reason(err)}`;
/** `isListRead`: the list was read again after the failure, and something is left. */
export const notAllRemovedText = (err: unknown, isListRead: boolean): string =>
  `${!isListRead && mayHaveBeenSaved(err) ? 'We do not know if everything was deleted.' : 'Not everything was deleted.'} ${reason(err)}`;
export const notLoadedText = (err: unknown): string => `This list could not be loaded. ${reason(err)}`;
/** "Delete all" reads the list again first. It could not, so nothing was sent. */
export const notReadAgainText = (err: unknown): string => `Not deleted. ${notLoadedText(err)}`;
/** That read found a recipe that was not on screen yet. */
export const LIST_CHANGED = 'Nothing is deleted yet. This list changed on another device.';
