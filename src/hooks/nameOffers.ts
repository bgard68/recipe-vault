import type { BuiltInChange } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { mayLink, type SameName } from '../utils/builtInRecipes';
import { BOTH_STAY, LINKED } from '../utils/demoActionText';
import { linkChange } from '../utils/demoLinks';
import { latestAction } from './latestAction';
import type { ActionResult, Publications } from './usePublications';
import type { DemoAction } from './useRowResults';

interface NameOffersOptions {
  recipes: readonly Recipe[];
  publications: Pick<Publications, 'readAgain' | 'requests'>;
  perform: (rowId: string, action: DemoAction) => Promise<ActionResult>;
  notify: (text: string) => void;
}

/** `working` while the links of several recipes are changed: no row's ID. */
const SEVERAL = 'several';

/** The two answers where a recipe of the owner's has the name of one of the app's. What is on offer stays when they fail. */
export function nameOffers({ recipes, publications, perform, notify }: NameOffersOptions) {
  const { readAgain, requests } = publications;

  const linking = (links: readonly BuiltInChange[], text: string): DemoAction => ({
    send: (run) => requests.sendLinks(links, run),
    isDone: ({ builtIns: stored }) =>
      links.every(({ builtInId, recipeId, keepBoth = [] }) => {
        const now = stored?.find((one) => one.builtInId === builtInId);
        return now && (recipeId === undefined || now.recipeId === recipeId) && keepBoth.every((id) => now.keepBoth.includes(id));
      }),
    text,
  });
  const change = async (action: DemoAction) => {
    const result = await perform(SEVERAL, action);
    if (result.outcome !== 'dropped' && result.text) notify(result.text);
  };

  return {
    takeMine: (offers: readonly SameName[]) =>
      change(
        latestAction({
          recipes,
          readAgain,
          // Answered on another device meanwhile: the offer goes by itself.
          text: '',
          build: (known) => {
            const possible = offers.filter((offer) => mayLink(recipes, known.builtIns, offer));
            if (possible.length === 0) return null;
            return linking(possible.map((offer) => linkChange(offer, known)), LINKED);
          },
        })
      ),
    keepBoth: async (offers: readonly SameName[]) => {
      if (offers.length === 0) return;
      await change(linking(offers.map(({ builtInId, recipeId }) => ({ builtInId, keepBoth: [recipeId] })), BOTH_STAY));
    },
  };
}
