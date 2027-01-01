// The recipes that come with the app, seen from the owner's own list: which are missing there, and which
// copies still lack their photo. Only builtInPhoto asks for anything, a file of the app itself.
import { canonicalSampleId } from '../api/sampleRestore';
import { DEMO_RECIPES } from '../data/demoRecipes';
import { SAMPLE_PHOTOS } from '../data/samplePhotos';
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

/** The app's own photo of a built-in recipe, as base64 in the size an upload may have. */
export async function builtInPhoto({ id }: Recipe, signal: AbortSignal): Promise<string> {
  const response = await fetch(SAMPLE_PHOTOS[id], { signal });
  if (!response.ok) throw new Error(`The app's photo could not be read (${response.status}).`);
  return await photoToBase64(await shrinkPhoto(await response.blob()));
}
