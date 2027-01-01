import type { PublicationList } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import type { Known } from '../utils/demoLinks';
import { publicationProblem } from '../utils/publicationMessages';
import { knownFrom } from './useDemoUpdate';
import type { Publications } from './usePublications';
import { NotSentError, type DemoAction } from './useRowResults';

interface LatestActionOptions {
  recipes: readonly Recipe[];
  readAgain: Publications['readAgain'];
  /** What the owner is told when there was nothing to send. */
  text: string;
  /** The action, from the list as it is stored now. Null when there is nothing to send. May throw NotSentError. */
  build: (known: Known, list: PublicationList) => DemoAction | null;
}

/**
 * An action that reads the list again before it sends anything. The API stores every place of a recipe as it is
 * sent, so one taken from an old list would undo what another tab or device has changed since.
 */
export function latestAction({ recipes, readAgain, text, build }: LatestActionOptions): DemoAction {
  let sending: DemoAction | null = null;
  return {
    send: async (run) => {
      const read = await readAgain(run.isCurrent);
      // The session has ended: nobody hears of it.
      if (!read) return;
      if ('error' in read) throw new NotSentError(`Not changed. ${publicationProblem(read.error)}`, read.error);
      sending = build(knownFrom(recipes, read.list), read.list);
      await sending?.send(run);
    },
    isDone: (list) => sending?.isDone(list) === true,
    get text() {
      return sending?.text ?? text;
    },
  };
}
