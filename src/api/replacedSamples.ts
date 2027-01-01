// The app's recipes that the owner replaced by one of their own, or turned off, in a visitor's demo list. One
// that the visitor has not changed leaves the list, and is written down as taken, with their rating and
// favorite: the recipe in its place gets those, and it comes back with them when it is the app's turn again.
// What the visitor changed or deleted themselves stays so. Pure: recipesLocal.ts reads and stores.
import { samplesFor } from '../data/demoRecipes';
import type { PublicDemo, PublicRecipe } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import {
  contentOf,
  copyOf,
  followPublicRecipes,
  NOT_FOLLOWED,
  type CopyRecord,
  type FollowScope,
  type TakenSample,
  type TakenSamples,
} from './publicCopies';
import { canonicalSampleId, sampleFor, type SampleRestoreMode } from './sampleRestore';

type Copies = Pick<CopyRecord, 'given' | 'taken'>;
type Opinion = Pick<Recipe, 'rating' | 'favorite'>;

/** By the app's ID, the public recipe that the demo shows in its place. */
function standInsOf({ recipes }: PublicDemo): Map<string, PublicRecipe> {
  const standIns = new Map<string, PublicRecipe>();
  for (const recipe of recipes) {
    const { inDemo, replaces } = recipe;
    if (inDemo && replaces !== undefined && !standIns.has(replaces)) standIns.set(replaces, recipe);
  }
  return standIns;
}

/** The visitor's own word where there is one. */
const merged = (first: Opinion, second: Opinion): Opinion => ({
  rating: first.rating || second.rating,
  favorite: first.favorite || second.favorite,
});

/** The visitor deleted the recipe that was in its place, and so the dish. */
const isDeleted = ({ standInId }: TakenSample, listed: ReadonlyMap<string, Recipe>, { given }: Copies): boolean =>
  standInId !== undefined && !listed.has(standInId) && given.has(standInId);

const byId = (recipes: readonly Recipe[]) => new Map(recipes.map((recipe) => [recipe.id, recipe]));

/** Those that are away only because the owner took them. */
function awayFrom(recipes: readonly Recipe[], copies: Copies): string[] {
  const listed = byId(recipes);
  const present = new Set(recipes.map(({ id }) => canonicalSampleId(id)));
  return [...copies.taken].filter(([id, one]) => !present.has(id) && !isDeleted(one, listed, copies)).map(([id]) => id);
}

export const hasTakenSamples = (recipes: readonly Recipe[], copies: Copies): boolean =>
  awayFrom(recipes, copies).length > 0;

interface FollowDemoOptions {
  recipes: readonly Recipe[];
  copies: Copies;
  demo: PublicDemo;
  scope?: FollowScope;
  userId: string;
  now: string;
}

/** The list as it should be now that the demo is like this, and what is then to be written down. */
export function followPublicDemo({ recipes, copies, demo, scope = {}, userId, now }: FollowDemoOptions) {
  const samples = new Map(samplesFor(userId).map((sample) => [sample.id, sample]));
  const standIns = new Map([...standInsOf(demo)].filter(([id]) => samples.has(id)));
  const hidden = new Set(demo.hidden);
  const followed = followPublicRecipes({
    recipes,
    given: copies.given,
    offered: demo.recipes,
    scope,
    apart: new Set([...standIns.values()].map(({ id }) => id)),
    hasTaken: hasTakenSamples(recipes, copies),
    userId,
    now,
  });
  const given = new Map(followed.given);
  const taken = new Map(copies.taken);
  const before = byId(recipes);
  const removed = new Set<Recipe>();
  const added: Recipe[] = [];
  /** By ID, what the visitor said about the recipe in whose place these are. */
  const opinions = new Map<string, Opinion>();

  /** What is open stays as it is, and so does all that goes with it, until it is closed. */
  const follows = (ids: readonly (string | undefined)[]) => {
    const has = (id: string) => ids.includes(canonicalSampleId(id));
    if (scope.onlyId !== undefined) return has(scope.onlyId);
    return scope.heldId === undefined || !has(scope.heldId);
  };

  /** Puts the recipe in the list, unless it is there or the visitor deleted it. True when it is in the list. */
  const showStandIn = (standIn: PublicRecipe, opinion: Opinion): boolean => {
    opinions.set(standIn.id, opinion);
    if (before.has(standIn.id)) return true;
    if (copies.given.has(standIn.id)) return false;
    const copy = copyOf(standIn, userId, now);
    added.push(copy);
    given.set(standIn.id, contentOf(copy));
    return true;
  };

  for (const [id, sample] of samples) {
    const standIn = standIns.get(id);
    const isOff = standIn !== undefined || hidden.has(id);
    const was = taken.get(id);
    if ((!isOff && !was) || !follows([id, standIn?.id, was?.standInId])) continue;

    const mine = recipes.filter((recipe) => canonicalSampleId(recipe.id) === id);
    if (mine.length > 0) {
      // In the list, so not taken, whatever was written down before.
      taken.delete(id);
      if (!isOff) continue;
      const original = contentOf(sample);
      if (mine.some((recipe) => contentOf(recipe) !== original)) {
        if (standIn) showStandIn(standIn, { rating: 0, favorite: false });
        continue;
      }
      // The visitor deleted the recipe that would take its place, and not this one: they keep it.
      if (standIn && !before.has(standIn.id) && copies.given.has(standIn.id)) continue;
      const opinion = mine.reduce<Opinion>(merged, { rating: 0, favorite: false });
      if (standIn) showStandIn(standIn, opinion);
      for (const recipe of mine) removed.add(recipe);
      const { rating, favorite } = opinion;
      taken.set(id, { rating, favorite, ...(standIn && { standInId: standIn.id }) });
      continue;
    }

    if (!was || isDeleted(was, before, copies)) {
      // Deleted by the visitor. A new one in its place would bring the dish back.
      if (standIn && !before.has(standIn.id) && !given.has(standIn.id)) given.set(standIn.id, NOT_FOLLOWED);
      continue;
    }
    // What they said since about the one in its place counts.
    const { rating, favorite } = (was.standInId !== undefined && before.get(was.standInId)) || was;
    if (!isOff) {
      added.push({ ...sampleFor(sample, userId, now), rating, favorite });
      taken.delete(id);
      continue;
    }
    const shown = standIn !== undefined && showStandIn(standIn, { rating, favorite });
    const standInId = shown ? standIn.id : was.standInId;
    taken.set(id, { rating, favorite, ...(standInId !== undefined && { standInId }) });
  }

  const withOpinion = (recipe: Recipe): Recipe => {
    const opinion = opinions.get(recipe.id);
    if (!opinion) return recipe;
    const { rating, favorite } = merged(recipe, opinion);
    return rating === recipe.rating && favorite === recipe.favorite ? recipe : { ...recipe, rating, favorite };
  };
  const next = [...added, ...followed.next.filter((recipe) => !removed.has(recipe))].map(withOpinion);
  return { next, given, taken };
}

/**
 * The app's recipes that "Add back missing samples" and "Reset" leave out. `demo` is null while it is not
 * known: then those that are away now.
 */
export function samplesLeftOut(demo: PublicDemo | null, recipes: readonly Recipe[], copies: Copies): Set<string> {
  return new Set(demo ? [...standInsOf(demo).keys(), ...demo.hidden] : awayFrom(recipes, copies));
}

interface AfterRestoreOptions {
  before: readonly Recipe[];
  next: readonly Recipe[];
  /** See samplesLeftOut. */
  leftOut: ReadonlySet<string>;
  copies: Copies;
  demo: PublicDemo | null;
  mode: SampleRestoreMode;
  userId: string;
}

/**
 * What is to be written down as taken once the samples were restored. The visitor asked for all of them, so
 * those left out come back as well, when it is their turn again.
 */
export function takenAfterRestore(options: AfterRestoreOptions): TakenSamples {
  const { before, next, leftOut, copies, demo, mode, userId } = options;
  const present = new Set(next.map(({ id }) => canonicalSampleId(id)));
  const away = new Set(awayFrom(before, copies));
  const standIns = demo ? standInsOf(demo) : new Map<string, PublicRecipe>();
  const taken = new Map<string, TakenSample>();
  for (const sample of samplesFor(userId)) {
    const { id } = sample;
    if (!leftOut.has(id) || present.has(id)) continue;
    const was = away.has(id) ? copies.taken.get(id) : undefined;
    const standInId = standIns.get(id)?.id ?? was?.standInId;
    const { rating, favorite } = (mode === 'missing' && was) || sample;
    taken.set(id, { rating, favorite, ...(standInId !== undefined && { standInId }) });
  }
  return taken;
}
