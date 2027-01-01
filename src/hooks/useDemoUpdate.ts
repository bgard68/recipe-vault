import type { PublicationList } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { isUneditedCopy } from '../utils/builtInRecipes';
import { ANOTHER_RUNS, isChangeUnclear, notChangedText, updatedInDemoText } from '../utils/demoActionText';
import { publicationIn, questionAbout, standsForOf, type Known } from '../utils/demoLinks';
import { publicationProblem } from '../utils/publicationMessages';
import type { ActionResult, Publications } from './usePublications';
import { NotSentError, type DemoAction } from './useRowResults';

/** What came of sending a recipe to where it is public. */
export type UpdateResult =
  | { outcome: 'done'; text: string }
  /** `reason` alone is why, for a text that begins in another way. */
  | { outcome: 'failed'; text: string; reason: string; isUnclear: boolean }
  /** It has new notes or a new photo: the question about them is open. */
  | { outcome: 'asked' }
  /** It is not in the demo, nor do new accounts get it. Nothing was sent. */
  | { outcome: 'notPublic' }
  /** Its session has ended or another action runs. */
  | { outcome: 'dropped' };

interface UseDemoUpdateOptions {
  recipes: readonly Recipe[];
  publications: Publications;
  perform: (rowId: string, action: DemoAction) => Promise<ActionResult>;
  /** The action that sends the recipe as it is now, with what may go out unasked. */
  updating: (recipe: Recipe, known: Known) => DemoAction;
  ask: (recipeId: string) => void;
}

/** What is known by a list just read; `saved` is newer than the recipe on screen. */
export const knownFrom = (recipes: readonly Recipe[], list: PublicationList, saved?: Recipe): Known => ({
  recipes: saved ? recipes.map((one) => (one.id === saved.id ? saved : one)) : recipes,
  builtIns: list.builtIns ?? [],
  publications: list.publications,
});

/**
 * Sends a recipe as it is now to where it is public, or asks about new notes or a new photo. The list is read
 * first: in one from before the last save, new notes look like those that are public. Straight after a save,
 * give the `saved` recipe: the list on screen may still hold the one before it.
 */
export function useDemoUpdate({ recipes, publications, perform, updating, ask }: UseDemoUpdateOptions) {
  return async (recipeId: string, saved?: Recipe): Promise<UpdateResult> => {
    const recipe = saved ?? recipes.find(({ id }) => id === recipeId);
    if (!recipe) return { outcome: 'notPublic' };
    let found: 'notPublic' | 'asks' | undefined;
    let notRead: { error: unknown } | undefined;
    let sending: DemoAction | undefined;
    const result = await perform(recipeId, {
      send: async (run) => {
        const read = await publications.readAgain(run.isCurrent);
        if (!read) return;
        if ('error' in read) {
          notRead = read;
          return;
        }
        const known = knownFrom(recipes, read.list, saved);
        const standsFor = standsForOf(recipeId, known);
        if (!publicationIn(known, recipeId)) {
          // An update must not make a recipe public that is not.
          if (standsFor?.link.hidden !== false) {
            found = 'notPublic';
            return;
          }
          // The demo shows just this already, as the app's recipe.
          if (isUneditedCopy(recipe, standsFor.builtIn, standsFor.link)) return;
        }
        if (questionAbout(recipe, 'update', known).asks) {
          found = 'asks';
          return;
        }
        sending = updating(recipe, known);
        await sending.send(run);
      },
      isDone: (list) => sending?.isDone(list) === true,
      text: updatedInDemoText(recipe.title),
    });
    if (result.outcome === 'dropped') return result;
    if (notRead) {
      const reason = publicationProblem(notRead.error);
      return { outcome: 'failed', text: `Not changed. ${reason}`, reason, isUnclear: false };
    }
    if (found === 'notPublic') return { outcome: 'notPublic' };
    if (found === 'asks') {
      ask(recipeId);
      return { outcome: 'asked' };
    }
    if (result.outcome === 'done') return result;
    const { error } = result;
    // Not begun: the app's own linking took too long.
    if (error instanceof NotSentError) return { outcome: 'failed', text: error.text, reason: ANOTHER_RUNS, isUnclear: false };
    return {
      outcome: 'failed',
      text: notChangedText(error),
      reason: publicationProblem(error),
      isUnclear: isChangeUnclear(error),
    };
  };
}
