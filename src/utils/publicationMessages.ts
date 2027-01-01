// What the site's owner is told about making a recipe public. The panel at the top of the page has its own
// words in demoPanelText.ts.
import type { Publication } from '../types/publicRecipe';
import { ApiError, requestErrorMessage } from './errors';
import { mayHaveBeenSaved, sentence, shortTitle } from './importMessage';

/** Asked before a recipe is taken off the public list. */
export const removeQuestion = (title: string): string => `Remove "${title}"?`;
export const OWN_RECIPE_STAYS = 'Your own recipe stays.';
export const COPIES_STAY = 'Accounts that already have it keep it.';

export const publicNowText = (title: string): string => `"${title}" is public now.`;
export const removedText = (title: string): string => `"${title}" is not public any more.`;

/** Above the list of recipes that could be made public, once no more can. */
export const noRoomText = (limit: number): string =>
  `${limit} of ${limit} recipes are public. Remove one before you add another.`;

/** Where a public recipe can be seen. */
export function placesText({ inDemo, forNewAccounts }: Pick<Publication, 'inDemo' | 'forNewAccounts'>): string {
  if (inDemo && forNewAccounts) return 'In the demo and for new accounts';
  return inDemo ? 'In the demo' : 'For new accounts only';
}

/**
 * True when updating would make notes or a photo public that are not public yet. The owner has to see
 * those first, so they are only ever sent from the window, which shows them.
 */
export const needsALook = ({ notesChanged, photoChanged }: Publication): boolean => notesChanged || photoChanged;

/** The notes or photo sent are not the recipe's own any more. Nothing was changed. */
export const isOutdated = (err: unknown): boolean => err instanceof ApiError && err.status === 409;

/** Why a request about public recipes failed, as a sentence. */
export function publicationProblem(err: unknown): string {
  if (isOutdated(err)) return 'Its notes or photo are not the ones you were shown any more. Look at them, then try again.';
  if (err instanceof ApiError) {
    if (err.status === 403) return 'This account may not make recipes public.';
    if (err.status === 404) return 'The recipe was not found. It may have been deleted.';
  }
  return sentence(requestErrorMessage(err, 'Something went wrong'));
}

/** Under the name of a recipe that "Update the demo" could not update. */
export const notUpdatedText = (err: unknown): string =>
  `${mayHaveBeenSaved(err) ? 'We do not know if it was updated. ' : ''}${publicationProblem(err)}`;

/** `doing`: "make it public", "update it" or "remove it". Never says it was not done when it may have been. */
export function failedText(title: string, doing: string, err: unknown): string {
  const unclear = mayHaveBeenSaved(err) && !isOutdated(err);
  const what = unclear ? `We do not know if we could ${doing}` : `We could not ${doing}`;
  return `"${shortTitle(title)}": ${what}. ${publicationProblem(err)}`;
}
