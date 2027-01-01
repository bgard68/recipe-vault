import { removePublication, savePublicationPlaces } from '../api/publicationsApi';
import { DEMO_RECIPES } from '../data/demoRecipes';
import type { Publication, PublicationList, PublicationPlaces } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { isUneditedCopy, sameNames } from '../utils/builtInRecipes';
import {
  ALL_UPDATED,
  givenText,
  inDemoText,
  noRoomInDemoText,
  NOT_IN_DEMO_NOW,
  notGivenText,
  notInDemoText,
  PLACES_CHANGED,
  updatedInDemoText,
} from '../utils/demoActionText';
import {
  choicesFor,
  linkChange,
  placeInDemo,
  publicationIn,
  questionAbout,
  standsForOf,
  type DemoPlace,
  type Known,
} from '../utils/demoLinks';
import { demoRows, type Ticked } from '../utils/demoRows';
import type { IncludePurpose } from '../utils/demoRowText';
import type { RecipeChanges } from '../utils/recipeChanges';
import { latestAction } from './latestAction';
import { nameOffers } from './nameOffers';
import type { RecipeMutationContext } from './recipeMutationContext';
import { knownFrom, useDemoUpdate } from './useDemoUpdate';
import { useIncludeQuestion } from './useIncludeQuestion';
import type { Publications, ToPublish } from './usePublications';
import { NotSentError, useRowResults, type DemoAction } from './useRowResults';

interface UseDemoActionsOptions {
  canPublish: boolean;
  /** The page "Manage demo" is open. Elsewhere, what went wrong is said in passing. */
  onPage: boolean;
  recipes: readonly Recipe[];
  /** False while it is not known which recipes the owner has. */
  ownListReady: boolean;
  recipeContext: RecipeMutationContext;
  changes: () => RecipeChanges;
  publications: Publications;
  /** useAddBuiltIns' `add`. */
  addCopies: (only?: Recipe) => Promise<void>;
}

/** A recipe of the owner's, one that comes with the app, or the two that are one on the page. */
export interface DemoTarget {
  recipe?: Recipe;
  builtInId?: string;
}

/** The actions of the page "Manage demo", and what each came to, by the ID of its row. One at a time. */
export function useDemoActions(options: UseDemoActionsOptions) {
  const { canPublish, onPage, recipes, ownListReady, recipeContext, changes, publications } = options;
  const { notify } = recipeContext;
  const { builtIns } = publications;
  const { send, sendLinks, show } = publications.requests;
  const results = useRowResults({ onPage, publications, notify });
  const { perform, performAndSay, fail } = results;

  const shownNow: Known = { recipes, builtIns: builtIns ?? [], publications: publications.publications };
  const publicationOf = (recipeId: string) => publicationIn(shownNow, recipeId);

  const publishing = (recipe: Recipe, purpose: IncludePurpose, known: Known, ticked?: Ticked): DemoAction => {
    const { id, title } = recipe;
    const choices = choicesFor(recipe, purpose, known, ticked);
    const standsFor = standsForOf(id, known);
    const isLinked = known.builtIns.some((one) => one.recipeId === id);
    const texts = { put: inDemoText, update: updatedInDemoText, options: updatedInDemoText, give: givenText };
    return {
      send: async (run) => {
        // A sample that only its ID links: the API needs to know it, for the app's photo above all.
        if (standsFor && !isLinked) {
          await sendLinks([linkChange({ builtInId: standsFor.builtIn.id, recipeId: id }, known)], run);
        }
        await send(id, choices, run);
      },
      isDone: ({ publications: all }) => {
        const now = all.find((one) => one.recipeId === id);
        return (
          now !== undefined &&
          !now.changed &&
          now.inDemo === choices.inDemo &&
          now.forNewAccounts === choices.forNewAccounts &&
          now.includesNotes === (choices.notes !== null) &&
          now.photo === choices.photo &&
          (now.appPhoto ?? false) === (choices.appPhoto ?? false)
        );
      },
      text: texts[purpose](title),
    };
  };

  const fromLatest = (text: string, build: (known: Known, list: PublicationList) => DemoAction | null) =>
    latestAction({ recipes, readAgain: publications.readAgain, text, build });

  /** What was ticked was said of the places on screen, so it must not go to others. */
  const answering = (recipe: Recipe, purpose: IncludePurpose, ticked: Ticked): DemoAction =>
    fromLatest('', (known) => {
      const { id } = recipe;
      const isNew = purpose === 'put' || purpose === 'give';
      // Only putting it in the demo may bring it there.
      if (!isNew && questionAbout(recipe, purpose, known).place === 'demo' && !placeInDemo(id, known).inDemo) {
        throw new NotSentError(NOT_IN_DEMO_NOW);
      }
      const [shown, now] = [publicationOf(id), publicationIn(known, id)];
      const isSame = shown?.inDemo === now?.inDemo && shown?.forNewAccounts === now?.forNewAccounts;
      if (!isSame || placeInDemo(id, shownNow).inDemo !== placeInDemo(id, known).inDemo) {
        throw new NotSentError(PLACES_CHANGED);
      }
      return publishing(recipe, purpose, known, ticked);
    });

  const question = useIncludeQuestion({
    canPublish,
    recipes,
    recipeContext,
    changes,
    publications,
    publish: (recipe, purpose, ticked) => perform(recipe.id, answering(recipe, purpose, ticked)),
  });

  /**
   * Makes the recipe public, or asks first when notes or a photo would go out that are not out yet. `change`
   * says what to do instead with one that is public already.
   */
  const sendOrAsk = async (
    recipe: Recipe,
    purpose: 'put' | 'give',
    change: (now: Publication) => DemoAction | null = () => null
  ) => {
    let asks = false;
    const action = fromLatest('', (known, { limit }) => {
      const now = publicationIn(known, recipe.id);
      const changing = now && change(now);
      if (changing) return changing;
      if (!now && known.publications.length >= limit) throw new NotSentError(noRoomInDemoText(limit));
      asks = questionAbout(recipe, purpose, known).asks;
      return asks ? null : publishing(recipe, purpose, known);
    });
    const result = await perform(recipe.id, action);
    if (result.outcome === 'failed') fail(recipe.id, recipe.title, result.text);
    else if (result.outcome === 'done' && asks) question.ask(recipe.id, purpose);
    else if (result.outcome === 'done') notify(result.text);
  };

  /** Shows that the recipe is in these places only; in none of them it is not public. */
  const showPlaces = (recipeId: string, places: PublicationPlaces) =>
    show((all) =>
      all.flatMap((one) => {
        if (one.recipeId !== recipeId) return [one];
        return places.inDemo || places.forNewAccounts ? [{ ...one, ...places }] : [];
      })
    );

  /** Changes only where a public recipe is shown. In no place any more, it is not public. */
  const moving = ({ recipeId }: Publication, places: PublicationPlaces, text: string): DemoAction => ({
    send: async ({ isCurrent }) => {
      if (places.inDemo || places.forNewAccounts) {
        await savePublicationPlaces(recipeId, places, { isSessionCurrent: isCurrent });
      } else await removePublication(recipeId, { isSessionCurrent: isCurrent });
      if (isCurrent()) showPlaces(recipeId, places);
    },
    isDone: ({ publications: all }) => {
      const now = all.find((one) => one.recipeId === recipeId);
      return (now?.inDemo ?? false) === places.inDemo && (now?.forNewAccounts ?? false) === places.forNewAccounts;
    },
    text,
  });

  /** Turns one of the app's recipes off or on, and with it the copy that stands for it. */
  const switching = (builtInId: string, recipe: Recipe | undefined, hidden: boolean, text: string): DemoAction => ({
    send: async (run) => {
      await sendLinks([{ builtInId, ...(recipe && { recipeId: recipe.id }), hidden }], run);
      const publication = recipe && publicationOf(recipe.id);
      if (hidden && publication && run.isCurrent()) {
        showPlaces(publication.recipeId, { inDemo: false, forNewAccounts: publication.forNewAccounts });
      }
    },
    isDone: ({ builtIns: links, publications: all }) =>
      (links?.find((one) => one.builtInId === builtInId)?.hidden ?? false) === hidden &&
      !(hidden && all.some((one) => one.recipeId === recipe?.id && one.inDemo)),
    text,
  });

  const turnOff = async ({ recipe, builtInId }: DemoTarget) => {
    const title = recipe?.title ?? DEMO_RECIPES.find(({ id }) => id === builtInId)?.title ?? '';
    const text = notInDemoText(title);
    if (builtInId !== undefined) {
      await performAndSay(recipe?.id ?? builtInId, title, switching(builtInId, recipe, true, text));
      return;
    }
    if (!recipe || !publicationOf(recipe.id)) return;
    const action = fromLatest(text, (known) => {
      const now = publicationIn(known, recipe.id);
      return now ? moving(now, { inDemo: false, forNewAccounts: now.forNewAccounts }, text) : null;
    });
    await performAndSay(recipe.id, title, action);
  };

  const turnOn = async ({ recipe, builtInId }: DemoTarget) => {
    const builtIn = DEMO_RECIPES.find(({ id }) => id === builtInId);
    const standsFor = recipe ? standsForOf(recipe.id, shownNow) : null;
    const showsTheApps = !recipe || (standsFor && isUneditedCopy(recipe, standsFor.builtIn, standsFor.link));
    if (builtIn && showsTheApps) {
      const title = recipe?.title ?? builtIn.title;
      await performAndSay(recipe?.id ?? builtIn.id, title, switching(builtIn.id, recipe, false, inDemoText(title)));
    } else if (recipe) await sendOrAsk(recipe, 'put');
  };

  const tryUpdate = useDemoUpdate({
    recipes,
    publications,
    perform,
    updating: (recipe, known) => publishing(recipe, 'update', known),
    ask: (recipeId) => question.ask(recipeId, 'update'),
  });
  const update = async (recipeId: string) => {
    const result = await tryUpdate(recipeId);
    const title = recipes.find(({ id }) => id === recipeId)?.title ?? '';
    if (result.outcome === 'done') notify(result.text);
    else if (result.outcome === 'failed') fail(recipeId, title, result.text);
  };

  const setForNewAccounts = async ({ recipe }: DemoTarget, give: boolean) => {
    if (!recipe) return;
    const text = give ? givenText(recipe.title) : notGivenText(recipe.title);
    const move = (now: Publication) => moving(now, { inDemo: now.inDemo, forNewAccounts: give }, text);
    if (give) {
      await sendOrAsk(recipe, 'give', move);
      return;
    }
    if (!publicationOf(recipe.id)) return;
    const action = fromLatest(text, (known) => {
      const now = publicationIn(known, recipe.id);
      return now ? move(now) : null;
    });
    await performAndSay(recipe.id, recipe.title, action);
  };

  /** Every edited one that needs no look. None when the API is too old to say what is linked: no row is shown then. */
  const toUpdate = (list: PublicationList): ToPublish[] =>
    (list.builtIns ? demoRows({ recipes, publications: list.publications, links: list.builtIns }) : [])
      .filter(({ edit }) => edit === 'update')
      .map(({ recipe }) => ({
        recipeId: recipe.id,
        title: recipe.title,
        choices: choicesFor(recipe, 'update', knownFrom(recipes, list)),
      }));

  const updateAll = async () => {
    results.forget();
    const result = await publications.updateAll(toUpdate);
    if (result.outcome === 'dropped') return;
    if (result.outcome === 'notRead') {
      results.sayUpdated({ problem: result.problem }, new Map(), result.problem);
      return;
    }
    const reasons = new Map(result.failures);
    for (const recipeId of result.outdated) {
      reasons.set(recipeId, 'Not changed. Its notes or photo changed a moment ago: look at them first.');
    }
    const count = new Set(result.updated.map(({ recipeId }) => recipeId)).size;
    const notAll = reasons.size > 0 ? 'Not everything in the demo is updated. Open Manage demo to see why.' : '';
    results.sayUpdated({ updated: count, failed: reasons.size }, reasons, notAll);
    if (reasons.size === 0) notify(ALL_UPDATED);
  };

  return {
    /** Null while it is not known what is linked and what is off: then no row can say where it is. */
    builtIns,
    working: results.working,
    failures: results.failures,
    updated: results.updated,
    progress: publications.progress,
    offers: builtIns && ownListReady ? sameNames(recipes, builtIns) : [],
    question: {
      ...question,
      publication: question.recipe ? publicationOf(question.recipe.id) : undefined,
      standsFor: question.recipe ? standsForOf(question.recipe.id, shownNow) : null,
      /** Another action runs, so the answer cannot be sent. */
      waits: publications.busy && !question.busy,
    },
    /** Null while it is not known whether the demo shows the recipe. */
    placeOf: (recipeId: string): DemoPlace | null => (builtIns ? placeInDemo(recipeId, shownNow) : null),
    busy: publications.busy,
    /** `update` for after a save: says nothing by itself. */
    tryUpdate,
    turnOn,
    turnOff,
    update,
    setForNewAccounts,
    openOptions: (recipeId: string) => question.ask(recipeId, 'options'),
    updateAll,
    copy: async (builtInId?: string) => {
      const only = DEMO_RECIPES.find(({ id }) => id === builtInId);
      // Not every one of them because the one that was asked for is unknown.
      if (builtInId === undefined || only) await options.addCopies(only);
    },
    ...nameOffers({ recipes, publications, perform, notify }),
    /** For the end of a session: nothing of it may reach the next person. */
    reset: () => {
      question.reset();
      results.reset();
    },
  };
}

export type DemoActions = ReturnType<typeof useDemoActions>;
