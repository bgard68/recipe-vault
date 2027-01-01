// What the site's owner is told after an action on the page "Manage demo": in passing when it worked, and under
// the recipe when it did not.
import { mayHaveBeenSaved, shortTitle } from './importMessage';
import { isOutdated, LinkTakenError, publicationProblem } from './publicationMessages';

const named = (title: string) => `“${shortTitle(title)}”`;

export const inDemoText = (title: string): string => `${named(title)} is in the demo. Anyone can see it.`;
export const notInDemoText = (title: string): string => `${named(title)} is not in the demo.`;
export const updatedInDemoText = (title: string): string => `${named(title)} is updated.`;
export const givenText = (title: string): string => `New accounts get ${named(title)} now.`;
export const notGivenText = (title: string): string => `New accounts do not get ${named(title)} any more.`;
export const ALL_UPDATED = 'Updated.';

/** After "Use mine". */
export const LINKED = 'Done.';
export const BOTH_STAY = 'Both stay.';

/** The change may have been made all the same. */
export const isChangeUnclear = (err: unknown): boolean => mayHaveBeenSaved(err) && !isOutdated(err);

/** Whole sentences. Never says that nothing was changed when it may have been. */
export const notChangedText = (err: unknown): string =>
  `${isChangeUnclear(err) ? 'We do not know if it was changed.' : 'Not changed.'} ${publicationProblem(err)}`;

/** An answer about a recipe that another tab or device has changed meanwhile. Nothing was sent. */
export const NOT_IN_DEMO_NOW = 'Not changed. This recipe is not in the demo any more.';
export const PLACES_CHANGED = 'Not changed. This recipe was changed somewhere else. Look at it, then try again.';

/** After "Save and Update Demo". The recipe is saved in all of these. */
export const SAVED_AND_UPDATED = 'Saved. The demo is updated.';
export const SAVED_NOT_IN_DEMO = 'Saved. This recipe is not in the demo any more.';
export const ANOTHER_RUNS = 'Another change of the demo is running. Try again when it is done.';
export const savedNotUpdatedText = (reason: string, isUnclear = false): string =>
  `Saved. ${isUnclear ? 'We do not know if the demo was updated.' : 'The demo was not updated.'} ${reason}`;

/** Under a recipe that is one too many. */
export const noRoomInDemoText = (limit: number): string =>
  `${limit} recipes of your own is the most there can be. Turn one off first.`;

/** The recipes are copied all the same, and the page offers to use them. */
export const copiesNotLinkedText = (err: unknown): string => {
  // Not "try again": that would sound like copying again, and the copies are there.
  const reason =
    err instanceof LinkTakenError
      ? 'The demo was changed somewhere else. Reload the page to see how it is now.'
      : publicationProblem(err);
  return `Copied, but the demo does not use your copies yet. ${reason}`;
};
