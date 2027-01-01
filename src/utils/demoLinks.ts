// Which of the app's recipes one of the owner's stands for, and what goes out of it: the requests that say so.
// Pure.
import { DEMO_RECIPES } from '../data/demoRecipes';
import type { BuiltInChange, BuiltInLink, Publication, PublicationChoices } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { samplesToLink, type SameName } from './builtInRecipes';
import { contentToSend, questionFor, type IncludeQuestion, type StandsFor, type Ticked } from './demoRows';
import type { IncludePurpose } from './demoRowText';

/** The owner's recipes, and what is stored about them for the demo. */
export interface Known {
  recipes: readonly Recipe[];
  builtIns: readonly BuiltInLink[];
  publications: readonly Publication[];
}

/**
 * The link of the two, to be stored. Off was said of the app's recipe alone, so it must not take a recipe of
 * the owner's out of the demo that is in it.
 */
export function linkChange(
  { builtInId, recipeId }: Pick<SameName, 'builtInId' | 'recipeId'>,
  { builtIns, publications }: Omit<Known, 'recipes'>
): BuiltInChange {
  const isOff = builtIns.some((one) => one.builtInId === builtInId && one.hidden && one.recipeId !== recipeId);
  const isShown = publications.some((one) => one.recipeId === recipeId && one.inDemo);
  return { builtInId, recipeId, ...(isOff && isShown && { hidden: false }) };
}

/** As demoRows pairs them: by the stored link, or by the ID of a sample that is not linked yet. */
export function standsForOf(recipeId: string, known: Known): StandsFor | null {
  const { recipes, builtIns } = known;
  const linked = builtIns.find((one) => one.recipeId === recipeId);
  if (!linked && !samplesToLink(recipes, builtIns).includes(recipeId)) return null;
  const builtIn = DEMO_RECIPES.find(({ id }) => id === (linked?.builtInId ?? recipeId));
  if (!builtIn) return null;
  if (linked) return { builtIn, link: linked };
  const stored = builtIns.find((one) => one.builtInId === recipeId);
  const { hidden = stored?.hidden ?? false } = linkChange({ builtInId: recipeId, recipeId }, known);
  const { copiedPhoto = null, keepBoth = [] } = stored ?? {};
  return { builtIn, link: { builtInId: recipeId, recipeId, hidden, copiedPhoto, keepBoth } };
}

export const publicationIn = ({ publications }: Pick<Known, 'publications'>, recipeId: string): Publication | undefined =>
  publications.find((one) => one.recipeId === recipeId);

/** Whether the demo shows one of the owner's recipes, and in place of which of the app's. */
export interface DemoPlace {
  inDemo: boolean;
  builtInId?: string;
}

export function placeInDemo(recipeId: string, known: Known): DemoPlace {
  const standsFor = standsForOf(recipeId, known);
  if (standsFor) return { inDemo: !standsFor.link.hidden, builtInId: standsFor.builtIn.id };
  return { inDemo: publicationIn(known, recipeId)?.inDemo === true };
}

/** What has to be asked before the recipe goes out: see questionFor. */
export const questionAbout = (recipe: Recipe, purpose: IncludePurpose, known: Known): IncludeQuestion =>
  questionFor(purpose, recipe, standsForOf(recipe.id, known), publicationIn(known, recipe.id));

/** What goes out without a question, or with `ticked` what the owner chose. */
export function choicesFor(recipe: Recipe, purpose: IncludePurpose, known: Known, ticked?: Ticked): PublicationChoices {
  const publication = publicationIn(known, recipe.id);
  const { place, parts } = questionAbout(recipe, purpose, known);
  const { notes, photo, appPhoto } = contentToSend(recipe, standsForOf(recipe.id, known), parts, ticked);
  return {
    // A version that only new accounts get does not come into the demo by an update.
    inDemo: place === 'demo' || (purpose === 'give' && publication?.inDemo === true),
    forNewAccounts: purpose === 'give' || publication?.forNewAccounts === true,
    notes,
    photo,
    ...(appPhoto && { appPhoto }),
  };
}
