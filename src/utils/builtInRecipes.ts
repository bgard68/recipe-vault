// The recipes that come with the app, seen from the owner's own list: which are missing there, and which
// copies still lack their photo. Only builtInPhoto asks for anything, a file of the app itself.
import { canonicalSampleId } from '../api/sampleRestore';
import { DEMO_RECIPES } from '../data/demoRecipes';
import { SAMPLE_PHOTOS } from '../data/samplePhotos';
import type { BuiltInLink } from '../types/publicRecipe';
import type { Recipe, RecipeInput } from '../types/recipe';
import { photoToBase64 } from './backupPhotos';
import { ApiError, requestErrorMessage } from './errors';
import { mayHaveBeenSaved, sentence } from './importMessage';
import { importEntries } from './importPlan';
import { splitRepeats } from './importRepeats';
import { shrinkPhoto } from './shrinkPhoto';

/** Titles are compared like this: "Mexican Chili" and "mexican chili " are the same recipe. */
export const titleKey = (title: string): string => title.trim().toLowerCase();

/** The built-in recipes of which the list has none by the same title. */
export function missingBuiltIns(recipes: readonly Recipe[]): Recipe[] {
  const listed = new Set(recipes.map(({ title }) => titleKey(title)));
  return DEMO_RECIPES.filter(({ title }) => !listed.has(titleKey(title)));
}

/** A built-in recipe as a new one of the owner's, without anybody's rating. */
export const asNewRecipe = (builtIn: Recipe): RecipeInput =>
  ({
    title: builtIn.title,
    description: builtIn.description,
    category: builtIn.category,
    difficulty: builtIn.difficulty,
    prepTime: builtIn.prepTime,
    cookTime: builtIn.cookTime,
    servings: builtIn.servings,
    rating: 0,
    favorite: false,
    tags: [...builtIn.tags],
    ingredients: builtIn.ingredients.map((ingredient) => ({ ...ingredient })),
    steps: [...builtIn.steps],
    notes: builtIn.notes,
    imageUrl: builtIn.imageUrl,
    sourceUrl: builtIn.sourceUrl,
    // Every field, the optional ones too: a new one left out here does not compile.
  }) satisfies Record<keyof RecipeInput, unknown>;

/**
 * What the owner is told once the recipes were sent. Only the `wanted` ones count: a request whose answer
 * was lost is sent again as it was, and can bring others with it.
 */
export function copiedText(added: readonly Recipe[], wanted: readonly Recipe[], failure: unknown): string {
  const titles = new Set(wanted.map(({ title }) => titleKey(title)));
  const asked = added.filter(({ title }) => titles.has(titleKey(title)));
  const others = added.length - asked.length;
  const extra =
    others > 0 ? ` An earlier request was sent again, and it copied ${others} other recipe${others === 1 ? '' : 's'} too.` : '';
  if (failure === null && asked.length >= wanted.length) {
    return (asked.length === 1 ? `"${asked[0].title}" copied.` : `${asked.length} recipes copied.`) + extra;
  }
  const done = `${asked.length} of ${wanted.length} recipe${wanted.length === 1 ? '' : 's'} copied.`;
  const why = failure === null ? '' : ` ${sentence(requestErrorMessage(failure, 'Something went wrong'))}`;
  // No room for more recipes: pressing again would get the same answer.
  if (failure instanceof ApiError && failure.status === 422) return `${done}${extra}${why}`;
  const unclear = mayHaveBeenSaved(failure) ? ' We do not know if the others were saved.' : '';
  return `${done}${extra}${why}${unclear} Press again to copy what is still missing. Nothing is copied twice.`;
}

/** A recipe in the list, and the built-in one whose photo it is to get. */
export interface PhotoWanted {
  recipe: Recipe;
  builtIn: Recipe;
}

const hasPhotoFile = ({ id }: Recipe) => SAMPLE_PHOTOS[id] !== undefined;

/** Those of `saved`, just made from built-in recipes, that have no photo yet. */
export function photosForSaved(saved: readonly Recipe[]): PhotoWanted[] {
  return saved.flatMap((recipe) => {
    const builtIn = DEMO_RECIPES.find(({ title }) => titleKey(title) === titleKey(recipe.title));
    return builtIn && hasPhotoFile(builtIn) && !recipe.photo ? [{ recipe, builtIn }] : [];
  });
}

/**
 * The copies in the list whose photo is still missing, as after a failure part-way. Only an unchanged
 * copy counts, whatever its rating: a changed one is the owner's own recipe. The samples that the account
 * was given show the app's photo by their id.
 */
export function copiesWithoutPhoto(recipes: readonly Recipe[]): PhotoWanted[] {
  const samples = new Set(DEMO_RECIPES.map(({ id }) => id));
  const copies = recipes
    .filter(({ id }) => !samples.has(canonicalSampleId(id)))
    .map((recipe) => ({ ...recipe, rating: 0, favorite: false }));
  const { listedAs } = splitRepeats(importEntries(DEMO_RECIPES.map(asNewRecipe)), copies);
  return [...listedAs].flatMap(([{ position }, same]) => {
    const builtIn = DEMO_RECIPES[position];
    if (!hasPhotoFile(builtIn) || same.some(({ photo }) => photo)) return [];
    return [{ recipe: same[0], builtIn }];
  });
}

/** Whether the recipe still says what the app's does. Its rating, favorite and photo do not count. */
export const isUnedited = (recipe: Recipe, builtIn: Recipe): boolean =>
  splitRepeats(importEntries([asNewRecipe(builtIn)]), [{ ...recipe, rating: 0, favorite: false }]).repeated.length > 0;

/**
 * Whether the recipe still has the app's own photo, by the same rule as the API: it is the sample itself,
 * without a photo of its own, or has the very picture that was uploaded for the copy.
 */
export const hasAppPhoto = (recipe: Recipe, link: Pick<BuiltInLink, 'builtInId' | 'copiedPhoto'>): boolean =>
  recipe.photo ? recipe.photo === link.copiedPhoto : recipe.id === link.builtInId;

/** Whether the demo shows this copy by showing the app's recipe. One whose photo was never uploaded does too. */
export const isUneditedCopy = (
  recipe: Recipe,
  builtIn: Recipe,
  link: Pick<BuiltInLink, 'builtInId' | 'copiedPhoto'>
): boolean => (!recipe.photo || hasAppPhoto(recipe, link)) && isUnedited(recipe, builtIn);

/** A recipe of the owner's with the name of one of the app's, which has no copy yet. */
export interface SameName {
  builtInId: string;
  recipeId: string;
  title: string;
}

/** By the app's ID, its copy; only those that are still in the list. */
function livingLinks(recipes: readonly Recipe[], links: readonly BuiltInLink[]): Map<string, string> {
  const ids = new Set(recipes.map(({ id }) => id));
  const living = new Map<string, string>();
  for (const { builtInId, recipeId } of links) if (recipeId !== null && ids.has(recipeId)) living.set(builtInId, recipeId);
  return living;
}

/** The built-in recipes still to be copied: a copy that the owner has renamed is known by its link. */
export function withoutCopy(recipes: readonly Recipe[], links: readonly BuiltInLink[]): Recipe[] {
  const living = livingLinks(recipes, links);
  return missingBuiltIns(recipes).filter(({ id }) => !living.has(id));
}

/** Whether neither has another link. For one pair that has, the API refuses the whole request. */
export function mayLink(
  recipes: readonly Recipe[],
  links: readonly BuiltInLink[],
  { builtInId, recipeId }: Pick<SameName, 'builtInId' | 'recipeId'>
): boolean {
  const living = livingLinks(recipes, links);
  const mine = living.get(builtInId);
  return mine === undefined ? ![...living.values()].includes(recipeId) : mine === recipeId;
}

/** The samples that the owner's account was given, by ID, that are not linked yet. They need no question. */
export function samplesToLink(recipes: readonly Recipe[], links: readonly BuiltInLink[]): string[] {
  const ids = new Set(recipes.map(({ id }) => id));
  const living = livingLinks(recipes, links);
  const linked = new Set(living.values());
  const keptBeside = new Set(links.filter((one) => one.keepBoth.includes(one.builtInId)).map((one) => one.builtInId));
  return DEMO_RECIPES.map(({ id }) => id).filter(
    (id) => ids.has(id) && !living.has(id) && !linked.has(id) && !keptBeside.has(id)
  );
}

/**
 * Those to ask about: use the owner's in place of the app's? Not where two of the owner's recipes share the
 * name, and not again where the answer was to keep both.
 */
export function sameNames(recipes: readonly Recipe[], links: readonly BuiltInLink[]): SameName[] {
  const byTitle = new Map<string, Recipe[]>();
  for (const recipe of recipes) {
    const key = titleKey(recipe.title);
    byTitle.set(key, [...(byTitle.get(key) ?? []), recipe]);
  }
  const ids = new Set(recipes.map(({ id }) => id));
  const living = livingLinks(recipes, links);
  const linked = new Set(living.values());
  return DEMO_RECIPES.flatMap(({ id: builtInId, title }) => {
    const [mine, ...others] = byTitle.get(titleKey(title)) ?? [];
    if (!mine || others.length > 0 || ids.has(builtInId) || living.has(builtInId) || linked.has(mine.id)) return [];
    if (links.find((one) => one.builtInId === builtInId)?.keepBoth.includes(mine.id)) return [];
    return [{ builtInId, recipeId: mine.id, title: mine.title }];
  });
}

/** The app's own photo of a built-in recipe, as base64 in the size an upload may have. */
export async function builtInPhoto({ id }: Recipe, signal: AbortSignal): Promise<string> {
  const response = await fetch(SAMPLE_PHOTOS[id], { signal });
  if (!response.ok) throw new Error(`The app's photo could not be read (${response.status}).`);
  return await photoToBase64(await shrinkPhoto(await response.blob()));
}
