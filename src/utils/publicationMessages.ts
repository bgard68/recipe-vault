// Why a request about the owner's recipes in the demo failed. The other words of the page "Manage demo" are in
// demoRowText.ts and demoActionText.ts.
import { ApiError, requestErrorMessage } from './errors';
import { mayHaveBeenSaved, sentence } from './importMessage';

/** The notes or photo sent are not the recipe's own any more. Nothing was changed. */
export const isOutdated = (err: unknown): boolean => err instanceof ApiError && err.status === 409;

/** Another tab or device has meanwhile linked one of the app's recipes to another recipe. Nothing was changed. */
export class LinkTakenError extends Error {
  constructor(readonly cause: unknown) {
    super('Another link is in the way.');
    this.name = 'LinkTakenError';
  }
}

/** Why a request about public recipes failed, as a sentence. */
export function publicationProblem(err: unknown): string {
  if (err instanceof LinkTakenError) return 'This was changed somewhere else. Reload the page, then try again.';
  if (isOutdated(err)) return 'Its notes or photo are not the ones you were shown any more. Look at them, then try again.';
  if (err instanceof ApiError) {
    if (err.status === 403) return 'This account cannot change the demo.';
    if (err.status === 404) return 'The recipe was not found. It may have been deleted.';
  }
  return sentence(requestErrorMessage(err, 'Something went wrong'));
}

/** Under the name of a recipe that "Update all" could not update. */
export const notUpdatedText = (err: unknown): string =>
  `${mayHaveBeenSaved(err) ? 'We do not know if it was updated. ' : ''}${publicationProblem(err)}`;
