// The rows of "Manage demo": what the demo shows of each recipe, worked out from the owner's recipes, what is
// public of them, and which of them stand for a recipe that comes with the app. Pure.
import { DEMO_RECIPES } from '../data/demoRecipes';
import { INITIAL_RECIPES } from '../data/seedRecipes';
import type { BuiltInLink, Publication, PublicationChoices } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { hasAppPhoto, isUneditedCopy, samplesToLink, withoutCopy } from './builtInRecipes';
import type { IncludePurpose } from './demoRowText';
import { fold } from './searchText';

/**
 * Of a recipe's notes or photo. 'none': there is nothing of the owner's own, as it has none or the app's.
 * 'shown': exactly these are in the demo now. 'changed': others were. 'new': none were.
 */
export type PartState = 'none' | 'shown' | 'changed' | 'new';

export interface OwnParts {
  notes: PartState;
  photo: PartState;
}

/** 'update' can be sent at once. 'look' has notes or a photo that the owner has to see first. */
export type EditState = 'none' | 'update' | 'look';

/** One of the app's recipes that an own recipe stands for, and what is stored about the two. */
export interface StandsFor {
  builtIn: Recipe;
  link: BuiltInLink;
}

/** One recipe of the page. A copy that stands for one of the app's recipes is one row with it. */
export interface DemoRow {
  /** Stays the same when one of the app's recipes gets a copy or loses it. */
  key: string;
  /** What an action and its failure go by: the owner's recipe, or the app's while there is no copy. */
  id: string;
  recipe: Recipe;
  isOwn: boolean;
  /** The app's recipe that it is or stands for; null for a recipe that is only the owner's. */
  builtIn: Recipe | null;
  /** New accounts start with the app's recipe, so the owner's version can take its place there. */
  isStarter: boolean;
  /** Where the demo really is. */
  inDemo: boolean;
  /** Of the owner's version only. */
  forNewAccounts: boolean;
  edit: EditState;
  /** Of an edited one: who still has the old version. The demo comes first. */
  oldVersionIn: 'demo' | 'newAccounts';
  /** What a look is for. */
  lookAt: { notes: boolean; photo: boolean };
  /** The demo shows notes or a photo of the owner's own, or could: they can be chosen in the question. */
  hasOptions: boolean;
  /** One of the app's recipes that copying would add: not while the owner has a recipe of that name. */
  canCopy: boolean;
}

export interface DemoLists {
  recipes: readonly Recipe[];
  publications: readonly Publication[];
  links: readonly BuiltInLink[];
}

const STARTER_IDS: ReadonlySet<string> = new Set(INITIAL_RECIPES.map(({ id }) => id));
const NOTHING_TO_LOOK_AT = { notes: false, photo: false };

interface Pair extends StandsFor {
  copy: Recipe | undefined;
}

/** Each of the app's recipes with its copy, linked or known by its ID. No recipe is the copy of two. */
function pairUp({ recipes, links }: DemoLists, publicOf: ReadonlyMap<string, Publication>): Pair[] {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const linkOf = new Map(links.map((link) => [link.builtInId, link]));
  const taken = new Set<string>();
  const pairs = DEMO_RECIPES.map((builtIn): Pair => {
    const builtInId = builtIn.id;
    const link = linkOf.get(builtInId) ?? { builtInId, recipeId: null, hidden: false, copiedPhoto: null, keepBoth: [] };
    // A link to a recipe that was deleted says nothing. Off stays.
    const copy = link.recipeId === null || taken.has(link.recipeId) ? undefined : byId.get(link.recipeId);
    if (copy) taken.add(copy.id);
    return { builtIn, link, copy };
  });
  const toLink = new Set(samplesToLink(recipes, links));
  return pairs.map((pair) => {
    const { builtIn, link } = pair;
    const copy = toLink.has(builtIn.id) ? byId.get(builtIn.id) : undefined;
    if (pair.copy || !copy) return pair;
    // Not linked yet, so Off was said of the app's recipe alone: one that is public is in the demo.
    const hidden = link.hidden && publicOf.get(copy.id)?.inDemo !== true;
    return { builtIn, link: { ...link, recipeId: copy.id, hidden }, copy };
  });
}

function partState(isOwn: boolean, wasShown: boolean, isSame: boolean): PartState {
  if (!isOwn) return 'none';
  if (!wasShown) return 'new';
  return isSame ? 'shown' : 'changed';
}

/** What is public of the owner's version in the demo; undefined when the demo shows the app's, or nothing. */
const shownInDemo = (
  publication: Publication | undefined,
  standsFor: Pick<StandsFor, 'link'> | null
): Publication | undefined => (publication?.inDemo && !standsFor?.link.hidden ? publication : undefined);

/** `shown`: the version that is out. What came with the app is there anyway, so it is not the owner's own. */
function ownParts(recipe: Recipe, standsFor: StandsFor | null, shown: Publication | undefined): OwnParts {
  const hasNotes = recipe.notes.trim() !== '' && recipe.notes !== standsFor?.builtIn.notes;
  const hasPhoto = Boolean(recipe.photo) && !(standsFor && hasAppPhoto(recipe, standsFor.link));
  return {
    notes: partState(hasNotes, shown?.includesNotes === true, shown?.notesChanged === false),
    photo: partState(
      hasPhoto,
      Boolean(shown?.photo ?? shown?.appPhoto),
      shown?.photo === recipe.photo && shown?.photoChanged === false
    ),
  };
}

const isStarter = (standsFor: StandsFor | null): boolean => standsFor !== null && STARTER_IDS.has(standsFor.builtIn.id);

/** What is asked about one recipe before it goes out, and whether it has to be. */
export interface IncludeQuestion {
  /** Whose version it is about. */
  place: 'demo' | 'newAccounts';
  parts: OwnParts;
  /** What the owner has to see first. */
  lookAt: { notes: boolean; photo: boolean };
  asks: boolean;
}

/**
 * The one rule for when notes and photo are asked about. Where a version of the owner's is out already, only
 * what has changed in it counts: what they left out of it they are not asked again, and what the recipe
 * does not have any more needs no look. Without one, all of the owner's own is new.
 */
export function questionFor(
  purpose: IncludePurpose,
  recipe: Recipe,
  standsFor: StandsFor | null,
  publication: Publication | undefined
): IncludeQuestion {
  const shown = shownInDemo(publication, standsFor);
  const given = publication?.forNewAccounts ? publication : undefined;
  /** The demo shows the app's version in place of an edited copy. */
  const waitsForDemo =
    standsFor !== null && !standsFor.link.hidden && !isUneditedCopy(recipe, standsFor.builtIn, standsFor.link);
  const isForNewAccounts = purpose === 'give' || (purpose === 'update' && !shown && !waitsForDemo && given !== undefined);
  const out = isForNewAccounts ? given : shown;

  const parts = ownParts(recipe, standsFor, out);
  // New accounts get such a recipe with the app's photo, whatever the owner's is.
  if (isForNewAccounts && isStarter(standsFor)) parts.photo = 'none';
  const asked: PartState = out ? 'changed' : 'new';
  const lookAt = { notes: parts.notes === asked, photo: parts.photo === asked };
  return { place: isForNewAccounts ? 'newAccounts' : 'demo', parts, lookAt, asks: lookAt.notes || lookAt.photo };
}

/** What goes out of the owner's recipe beside its text. */
export type IncludedContent = Required<Pick<PublicationChoices, 'notes' | 'photo' | 'appPhoto'>>;

/** What the owner ticked, as it was on screen. */
export type Ticked = Pick<IncludedContent, 'notes' | 'photo'>;

/**
 * With `ticked`, what the owner chose; without, only what the demo shows already. What came with the app is
 * in both, as it is never asked about.
 */
export function contentToSend(recipe: Recipe, standsFor: StandsFor | null, parts: OwnParts, ticked?: Ticked): IncludedContent {
  const hasNotes = recipe.notes.trim() !== '';
  let notes = parts.notes === 'shown' ? recipe.notes : null;
  if (ticked) notes = ticked.notes;
  if (parts.notes === 'none') notes = hasNotes ? recipe.notes : null;
  if (standsFor && hasAppPhoto(recipe, standsFor.link)) return { notes, photo: null, appPhoto: true };
  const shownPhoto = parts.photo === 'shown' ? (recipe.photo ?? null) : null;
  return { notes, photo: ticked ? ticked.photo : shownPhoto, appPhoto: false };
}

function ownRow(recipe: Recipe, standsFor: StandsFor | null, publication: Publication | undefined): DemoRow {
  const shown = shownInDemo(publication, standsFor);
  const inDemo = standsFor ? !standsFor.link.hidden : shown !== undefined;
  const parts = ownParts(recipe, standsFor, shown);
  const { place, lookAt, asks } = questionFor('update', recipe, standsFor, publication);

  // Where the demo shows the app's version the API knows nothing of an edit, so it is compared here.
  const isEdited = shown
    ? shown.changed
    : (inDemo && standsFor !== null && !isUneditedCopy(recipe, standsFor.builtIn, standsFor.link)) ||
      (publication?.forNewAccounts === true && publication.changed);
  let edit: EditState = 'none';
  if (isEdited) edit = asks ? 'look' : 'update';
  return {
    key: standsFor ? `app-${standsFor.builtIn.id}` : `own-${recipe.id}`,
    id: recipe.id,
    recipe,
    isOwn: true,
    builtIn: standsFor?.builtIn ?? null,
    isStarter: isStarter(standsFor),
    inDemo,
    forNewAccounts: publication?.forNewAccounts === true,
    edit,
    oldVersionIn: place,
    lookAt: isEdited ? lookAt : NOTHING_TO_LOOK_AT,
    hasOptions: shown !== undefined && (parts.notes !== 'none' || parts.photo !== 'none'),
    canCopy: false,
  };
}

const appRow = ({ builtIn, link }: StandsFor, canCopy: boolean): DemoRow => ({
  key: `app-${builtIn.id}`,
  id: builtIn.id,
  recipe: builtIn,
  isOwn: false,
  builtIn,
  isStarter: STARTER_IDS.has(builtIn.id),
  inDemo: !link.hidden,
  forNewAccounts: false,
  edit: 'none',
  oldVersionIn: 'demo',
  lookAt: NOTHING_TO_LOOK_AT,
  hasOptions: false,
  canCopy,
});

/** Every recipe of the owner's, and those of the app that have no copy, by title. */
export function demoRows(lists: DemoLists): DemoRow[] {
  const publicOf = new Map(lists.publications.map((one) => [one.recipeId, one]));
  const pairs = pairUp(lists, publicOf);
  const pairOf = new Map(pairs.flatMap((pair) => (pair.copy ? [[pair.copy.id, pair] as const] : [])));
  // By the same rule as the copying itself, which goes by the name.
  const toCopy = new Set(withoutCopy(lists.recipes, lists.links).map(({ id }) => id));
  const rows = [
    ...lists.recipes.map((recipe) => ownRow(recipe, pairOf.get(recipe.id) ?? null, publicOf.get(recipe.id))),
    ...pairs.filter(({ copy }) => !copy).map((pair) => appRow(pair, toCopy.has(pair.builtIn.id))),
  ];
  // Two of one name are in the order of their keys, so that no press can swap them.
  return rows.sort((a, b) => a.recipe.title.localeCompare(b.recipe.title) || (a.key < b.key ? -1 : 1));
}

/** Every word of the search is somewhere in the title, which is all the page shows of a recipe. */
export function findRows(rows: readonly DemoRow[], search: string): readonly DemoRow[] {
  const words = fold(search).split(/\s+/).filter(Boolean);
  return rows.filter(({ recipe }) => {
    const title = fold(recipe.title);
    return words.every((word) => title.includes(word));
  });
}
