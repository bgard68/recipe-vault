// What the bar offers right after a recipe was deleted: to put it back.
import type { ActionOffer } from '../types/actionOffer';
import type { RestoredRecipe, RestoreDeleted, TitledDeletedRecipe } from '../types/deletedRecipe';
import { isGoneElsewhere, restoreFailedText } from './deletedMessages';
import { reportError } from './errors';

/** With an account the recipe is in Recently deleted afterwards. */
export const UNDO_MS = 10_000;

/** The toast of useRecipeMutations' handleDelete. */
export const RECIPE_DELETED = 'Recipe deleted';

const LONGEST_TITLE = 60;
/** On a phone the reason after it makes the bar high enough. */
const LONGEST_FAILED_TITLE = 30;

interface UndoOptions {
  /** The demo and the local preview keep no list, so there the bar stays until it is used or closed. */
  canOnlyUndo: boolean;
  /** The recipe had a picture of the user's own. */
  hadPhoto: boolean;
  /** useRecipeMutations' `handleRestore`. */
  restore: RestoreDeleted;
  /** Looks for the recipe that another tab or device may have put back. */
  refreshRecipes: () => void;
  notify: (message: string) => void;
}

/** In a text of several lines: a title can be 200 characters long. */
const short = (title: string, longest = LONGEST_TITLE): string =>
  title.length > longest ? `${title.slice(0, longest).trimEnd()}…` : title;

function backText(title: string, { recipe, newId }: RestoredRecipe, hadPhoto: boolean): string {
  const beside = newId ? ', beside the one you already have' : '';
  const without = hadPhoto && !recipe.photo ? ', without its photo' : '';
  return `“${short(title)}” is back${beside}${without}.`;
}

export function undoOffer(deleted: TitledDeletedRecipe, options: UndoOptions): ActionOffer {
  const { title } = deleted;
  const offer: ActionOffer = {
    text: { before: '“', name: title, after: '” deleted' },
    action: 'Undo',
    running: { before: 'Putting “', name: title, after: '” back…' },
    hint: 'You can undo this.',
    lasts: options.canOnlyUndo ? null : UNDO_MS,
    replaces: RECIPE_DELETED,
    run: async () => {
      try {
        const back = await options.restore(deleted);
        // Null: the session ended meanwhile, and nobody is to read about it.
        if (back) options.notify(backText(title, back, options.hadPhoto));
        return null;
      } catch (err) {
        if (isGoneElsewhere(err)) {
          options.notify(`“${short(title)}” was already put back, or is gone.`);
          options.refreshRecipes();
          return null;
        }
        reportError('Undo a delete', err);
        const text = restoreFailedText(err, `“${short(title, LONGEST_FAILED_TITLE)}” is still deleted.`);
        return { ...offer, text, action: 'Try again', hint: undefined, lasts: null, failed: true };
      }
    },
  };
  return offer;
}
