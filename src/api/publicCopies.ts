// The demo's copies of the owner's public recipes. A copy follows its public recipe, updates and removal,
// for as long as the visitor has not changed it; favorite and rating are theirs and are no change. What a
// copy was when it was given is written down, because that is what "changed" is judged against: the newest
// version differs from an untouched copy as well.
import { DEMO_RECIPES, samplesFor } from '../data/demoRecipes';
import type { PublicRecipe } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { isDomException } from '../utils/errors';
import { isPublicRecipeId } from '../utils/publicRecipeId';
import { storeInBrowser } from './browserStorage';
import { stableStringify } from './idempotencyKey';
import { canonicalSampleId } from './sampleRestore';

/** By public id, the content last given; NOT_FOLLOWED once the visitor deleted the copy. */
export type GivenCopies = ReadonlyMap<string, string>;
export const NOT_FOLLOWED = '';

/** What the visitor had said about a recipe of the app's when it was taken from the list. */
export interface TakenSample {
  rating: number;
  favorite: boolean;
  /** The public recipe that the list has in its place; missing when there is none. */
  standInId?: string;
}
/** By the app's ID, those that the owner replaced or turned off (replacedSamples.ts). */
export type TakenSamples = ReadonlyMap<string, TakenSample>;

const givenKey = (userId: string) => `recipe-vault.public.v1.${userId}`;

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    // The browser blocks storage. Nothing is read only to be stored again, and storing (storeInBrowser)
    // says so in words for the user. Anything else is a bug and is rethrown.
    if (isDomException(err, 'SecurityError')) return null;
    throw err;
  }
}

/** What is written down about the demo's copies. */
export interface CopyRecord {
  given: GivenCopies;
  taken: TakenSamples;
  /** When the public list was read (Date.now) that the stored copies follow; 0 when none was. */
  readAt: number;
}

const entriesOf = (value: unknown): [string, unknown][] =>
  typeof value === 'object' && value !== null ? Object.entries(value) : [];

/** Null for anything but what storeWithCopies writes. Which IDs are the app's is not known here. */
function toTaken(value: unknown): TakenSample | null {
  if (typeof value !== 'object' || value === null) return null;
  const { rating, favorite, standInId } = value as Partial<Record<keyof TakenSample, unknown>>;
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 0 || rating > 5) return null;
  return { rating, favorite: favorite === true, ...(isPublicRecipeId(standInId) && { standInId }) };
}

/** What is written down; nothing when it cannot be read. */
export function readCopyRecord(userId: string): CopyRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readRaw(givenKey(userId)) ?? 'null');
  } catch (err) {
    // Not JSON: something else wrote it, so it says nothing about this list.
    if (!(err instanceof SyntaxError)) throw err;
  }
  if (typeof parsed !== 'object' || parsed === null) return { given: new Map(), taken: new Map(), readAt: 0 };
  const { readAt, given, taken } = parsed as Partial<Record<keyof CopyRecord, unknown>>;
  return {
    given: new Map(
      entriesOf(given).filter(
        (entry): entry is [string, string] => isPublicRecipeId(entry[0]) && typeof entry[1] === 'string'
      )
    ),
    // A record from before this was written down has none.
    taken: new Map(
      entriesOf(taken).flatMap(([id, value]) => {
        const sample = toTaken(value);
        return sample ? [[id, sample] as const] : [];
      })
    ),
    // One that is still to come is from before the clock was set back, and would hold up every list until then.
    readAt: typeof readAt === 'number' && readAt <= Date.now() ? readAt : 0,
  };
}

/**
 * Stores the list and what is written down, both or neither: a new copy that is not written down would come
 * back after the visitor deleted it. Throws a BrowserStorageError when the storage is full or blocked.
 */
export function storeWithCopies(
  listKey: string,
  userId: string,
  next: readonly Recipe[],
  { given, taken, readAt }: CopyRecord
): void {
  const key = givenKey(userId);
  const before = readRaw(key);
  storeInBrowser(
    key,
    JSON.stringify({ readAt, given: Object.fromEntries(given), taken: Object.fromEntries(taken) })
  );
  try {
    storeInBrowser(listKey, JSON.stringify(next));
  } catch (err) {
    if (before === null) localStorage.removeItem(key);
    else localStorage.setItem(key, before);
    throw err;
  }
}

/** A copy as the visitor gets it now. Its photo is not in it: `photo` names a picture of the visitor's own. */
export function copyOf(offered: PublicRecipe, userId: string, now: string): Recipe {
  const { inDemo: _choice, photo: _public, replaces: _place, appPhoto: _app, appPhotoOf: _of, ...content } = offered;
  return { ...content, userId, rating: 0, favorite: false, createdAt: now, updatedAt: now };
}

/** Everything the visitor can change but favorite and rating. The ids of ingredients are not content. */
export function contentOf(copy: Recipe): string {
  const { id: _id, userId: _userId, rating: _rating, favorite: _favorite, ...rest } = copy;
  return stableStringify({
    ...rest,
    createdAt: undefined,
    updatedAt: undefined,
    ingredients: copy.ingredients.map(({ amount, unit, item }) => [amount, unit, item]),
    // Left out and empty are the same.
    sourceUrl: copy.sourceUrl || undefined,
    imageUrl: copy.imageUrl || undefined,
  });
}

/** Which copies follow; all of them when it is left out. */
export interface FollowScope {
  /** All but this one, which is open. */
  heldId?: string;
  /** This one alone, which was open before. Nothing new is added. */
  onlyId?: string;
}

interface FollowOptions {
  recipes: readonly Recipe[];
  given: GivenCopies;
  offered: readonly PublicRecipe[];
  scope?: FollowScope;
  /** Public recipes that are not added here: replacedSamples.ts decides about them. */
  apart?: ReadonlySet<string>;
  /** Samples of this list are only away because the owner took them, so its user wants samples. */
  hasTaken?: boolean;
  userId: string;
  now: string;
}

/** The list as it should be now that these recipes are public, and what is then to be written down. */
export function followPublicRecipes(options: FollowOptions) {
  const { recipes, given, offered, scope = {}, apart, hasTaken = false, userId, now } = options;
  const { heldId, onlyId } = scope;
  const follows = (id: string) => (onlyId === undefined ? id !== heldId : id === onlyId);
  const copies = new Map(offered.filter((r) => r.inDemo).map((r) => [r.id, copyOf(r, userId, now)]));
  const nextGiven = new Map(given);
  const listed = new Set(recipes.map(({ id }) => id));
  for (const id of given.keys()) if (!listed.has(id)) nextGiven.set(id, NOT_FOLLOWED);

  const kept = recipes.flatMap((recipe) => {
    const { id } = recipe;
    if (!isPublicRecipeId(id) || !follows(id)) return [recipe];
    const newest = copies.get(id);
    const last = given.get(id);
    if (last === undefined) nextGiven.set(id, newest ? contentOf(newest) : NOT_FOLLOWED);
    if (last === undefined || contentOf(recipe) !== last) return [recipe];
    if (!newest) {
      // Forgotten, not marked: it is given again if the owner puts the same one back.
      nextGiven.delete(id);
      return [];
    }
    if (contentOf(newest) === last) return [recipe];
    nextGiven.set(id, contentOf(newest));
    return [{ ...newest, rating: recipe.rating, favorite: recipe.favorite, createdAt: recipe.createdAt }];
  });

  // As for the app's own samples (withSamples): a visitor who deleted all of them wants no new ones.
  const samples = new Set(samplesFor(userId).map(({ id }) => id));
  const wantsSamples =
    hasTaken || recipes.some(({ id }) => isPublicRecipeId(id) || samples.has(canonicalSampleId(id)));
  const isNew = ({ id }: Recipe) =>
    onlyId === undefined && !given.has(id) && !listed.has(id) && !apart?.has(id);
  const added = [...copies.values()].filter(isNew);
  for (const copy of added) nextGiven.set(copy.id, wantsSamples ? contentOf(copy) : NOT_FOLLOWED);
  return { next: wantsSamples ? [...added, ...kept] : kept, given: nextGiven };
}

/** What is to be written down after these copies were put in the list as they are. */
export function withGiven(given: GivenCopies, restored: readonly Recipe[]): GivenCopies {
  const copies = restored.filter(({ id }) => isPublicRecipeId(id));
  return new Map([...given, ...copies.map((copy) => [copy.id, contentOf(copy)] as const)]);
}

/**
 * The list on screen with its copies as they are stored, and with those of the app's recipes that are stored:
 * the owner may have taken some or put some back. Only that: the rest of the stored list may have changes of
 * another tab, which this one shows when it is loaded. The same list when nothing differs.
 */
export function showStoredCopies(shown: Recipe[], stored: readonly Recipe[]): Recipe[] {
  const samples = new Set(DEMO_RECIPES.map(({ id }) => id));
  const isSample = (id: string) => samples.has(canonicalSampleId(id));
  const copies = new Map(stored.filter(({ id }) => isPublicRecipeId(id) || isSample(id)).map((r) => [r.id, r]));
  const listed = new Set(shown.map(({ id }) => id));
  const next = shown.flatMap((recipe) => {
    const sample = isSample(recipe.id);
    if (!sample && !isPublicRecipeId(recipe.id)) return [recipe];
    const copy = copies.get(recipe.id);
    if (!copy) return [];
    return [sample || stableStringify(copy) === stableStringify(recipe) ? recipe : copy];
  });
  const added = [...copies.values()].filter(({ id }) => !listed.has(id));
  const same = added.length === 0 && next.length === shown.length && next.every((r, i) => r === shown[i]);
  return same ? shown : [...added, ...next];
}
