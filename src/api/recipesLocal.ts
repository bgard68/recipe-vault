// The recipe API in browser-preview mode: the same operations as recipesHttp.ts, kept in this
// browser's localStorage under the preview user's id. recipesApi.ts picks one by storage mode.
import { DEMO_USER_ID, samplesFor } from '../data/demoRecipes';
import type { PublicRecipe } from '../types/publicRecipe';
import type { Recipe, RecipeInput } from '../types/recipe';
import { checkedParts, type DataPart } from '../utils/deleteParts';
import { ApiError, isDomException } from '../utils/errors';
import { makeId } from '../utils/format';
import { getCurrentSession } from './authSessionStore';
import { BrowserStorageError, storeInBrowser } from './browserStorage';
import { stableStringify } from './idempotencyKey';
import { openMealPlan, openShoppingList } from './kitchenApi';
import { markSamplesGiven, samplesNotGiven, withSamples } from './newSamples';
import {
  copyOf,
  readCopyRecord,
  storeWithCopies,
  withGiven,
  type CopyRecord,
  type FollowScope,
} from './publicCopies';
import { getPublicDemo } from './publicRecipesStore';
import { sanitizeRecipe } from './recipeSanitize';
import type { DeleteAllResult, VersionedRecipes } from './recipeResults';
import { followPublicDemo, hasTakenSamples, samplesLeftOut, takenAfterRestore } from './replacedSamples';
import type { VersionedRecipe } from './retriedConflict';
import { restoreSamplesInList, type SampleRestoreMode, type SampleRestoreResult } from './sampleRestore';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function storageKeyForUser(userId: string): string {
  return `recipe-vault.recipes.v3.${userId}`;
}

function localIds(userId: string) {
  return { userId, recipeId: () => makeId('recipe'), ingredientId: () => makeId('ing') };
}

/** Gives a list from an earlier visit the samples that the app has gained since, once. */
function addNewSamples(userId: string, recipes: Recipe[], now: string): Recipe[] {
  const samples = samplesNotGiven(userId);
  if (samples.length === 0) return recipes;
  const wantsSamples = hasTakenSamples(recipes, readCopyRecord(userId));
  const next = withSamples(samples, recipes, userId, now, wantsSamples);
  try {
    localStorage.setItem(storageKeyForUser(userId), JSON.stringify(next));
    markSamplesGiven(userId);
    return next;
  } catch (err) {
    // setItem throws QuotaExceededError when the storage is full and SecurityError when it is blocked.
    // The user asked for nothing here, so there is nothing to report: they see their own list, and the
    // next read tries again. Anything else is a bug and is rethrown.
    if (isDomException(err, 'SecurityError', 'QuotaExceededError')) return recipes;
    throw err;
  }
}

/** The stored list, with the samples on a first visit. Null when there is none that can be read. */
function readStoredRecipes(userId: string): Recipe[] | null {
  const key = storageKeyForUser(userId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      const seeded = samplesFor(userId).map((r) => ({ ...r, userId }));
      localStorage.setItem(key, JSON.stringify(seeded));
      markSamplesGiven(userId);
      return seeded;
    }
    const parsed: unknown = JSON.parse(raw);
    // Stored records were written by older versions or by imports that were not checked, so
    // they are checked on the way out too; a record with no title is left out.
    if (Array.isArray(parsed)) {
      const now = new Date().toISOString();
      const recipes = parsed.flatMap((r) => sanitizeRecipe(r, localIds(userId), now) ?? []);
      return addNewSamples(userId, recipes, now);
    }
  } catch (err) {
    // localStorage.getItem/setItem throw a SecurityError DOMException when the browser blocks
    // storage (some private modes) and setItem throws QuotaExceededError when it is full;
    // JSON.parse throws SyntaxError on corrupt data. In each case browser-preview mode can only
    // show the sample recipes, which is what readLocalRecipes does. Saving still fails loudly: see
    // writeLocalRecipes. Anything else is a bug and is rethrown.
    if (!(err instanceof SyntaxError || isDomException(err, 'SecurityError', 'QuotaExceededError'))) {
      throw err;
    }
  }
  return null;
}

function readLocalRecipes(userId: string): Recipe[] {
  return readStoredRecipes(userId) ?? samplesFor(userId).map((r) => ({ ...r, userId }));
}

// No catch: when the browser's storage is full or blocked, storeInBrowser throws, and the caller's
// handler shows its message. Swallowing it here made the UI report a save that was never kept.
function writeLocalRecipes(userId: string, recipes: Recipe[]): void {
  storeInBrowser(storageKeyForUser(userId), JSON.stringify(recipes));
}

export function currentLocalUserId(): string {
  return getCurrentSession()?.userId ?? 'local-preview-user';
}

export function localLoadRecipes(): Recipe[] {
  return readLocalRecipes(currentLocalUserId());
}

/** A missing recipe throws a 404 ApiError, as the API would. */
export function localGetRecipe(id: string): VersionedRecipe {
  const recipe = readLocalRecipes(currentLocalUserId()).find((r) => r.id === id);
  if (!recipe) throw new ApiError('Recipe not found.', 404);
  return { recipe, etag: null };
}

export function localCreateRecipe(input: RecipeInput): VersionedRecipe {
  const userId = currentLocalUserId();
  const now = new Date().toISOString();
  const recipe: Recipe = { ...input, id: makeId('recipe'), userId, createdAt: now, updatedAt: now };
  writeLocalRecipes(userId, [recipe, ...readLocalRecipes(userId)]);
  return { recipe, etag: null };
}

/** The fields of `input` that differ from `seen`. A link left out and an empty one are the same. */
function changedFields(input: Partial<RecipeInput>, seen: Recipe): Partial<RecipeInput> {
  const before = new Map<string, unknown>(Object.entries(seen));
  const text = (value: unknown) => JSON.stringify(value ?? '');
  return Object.fromEntries(Object.entries(input).filter(([field, value]) => text(value) !== text(before.get(field))));
}

/**
 * Changes the recipe as it is stored now, which another tab may have changed since this one read
 * it. `seen` is this tab's copy: the form sends every field, and only those the user changed are
 * written, so the other tab's changes to the rest stay. A recipe deleted there throws a 404
 * ApiError, as the API would.
 */
export function localUpdateRecipe(id: string, input: Partial<RecipeInput>, seen: Recipe): VersionedRecipe {
  const userId = currentLocalUserId();
  const recipes = readLocalRecipes(userId);
  const stored = recipes.find((r) => r.id === id);
  if (!stored) throw new ApiError('Recipe not found.', 404);
  const updated: Recipe = {
    ...stored,
    ...changedFields(input, seen),
    id: stored.id,
    userId: stored.userId,
    updatedAt: new Date().toISOString(),
  };
  writeLocalRecipes(
    userId,
    recipes.map((r) => (r.id === id ? updated : r))
  );
  return { recipe: updated, etag: null };
}

/** Puts the name of the recipe's own picture in it, or takes it out. The picture is photosLocal.ts's business. */
export function localSetPhoto(id: string, photo: string | undefined): VersionedRecipe {
  const userId = currentLocalUserId();
  const recipes = readLocalRecipes(userId);
  const stored = recipes.find((r) => r.id === id);
  if (!stored) throw new ApiError('Recipe not found.', 404);
  if (stored.photo === photo) return { recipe: stored, etag: null };
  const recipe: Recipe = { ...stored, photo, updatedAt: new Date().toISOString() };
  writeLocalRecipes(
    userId,
    recipes.map((r) => (r.id === id ? recipe : r))
  );
  return { recipe, etag: null };
}

/** A recipe another tab already deleted throws a 404 ApiError, as the API would. */
export function localDeleteRecipe(id: string): void {
  const userId = currentLocalUserId();
  const recipes = readLocalRecipes(userId);
  const kept = recipes.filter((r) => r.id !== id);
  if (kept.length === recipes.length) throw new ApiError('Recipe not found.', 404);
  writeLocalRecipes(userId, kept);
}

/** Whether the list has a recipe with this ID now. */
export function localHasRecipe(id: string): boolean {
  return readLocalRecipes(currentLocalUserId()).some((r) => r.id === id);
}

/** What is written down about this recipe as a copy of a public one; undefined when it is none. */
export function localGivenCopy(id: string): string | undefined {
  return readCopyRecord(currentLocalUserId()).given.get(id);
}

/**
 * Puts a deleted recipe back at the top of the list. `given` is what localGivenCopy said before the delete:
 * without it a copy of a public recipe would no longer follow its updates. Throws a 409 ApiError when the ID
 * is taken, and a BrowserStorageError, with nothing changed, when the storage is full or blocked.
 */
export function localPutBackRecipe(recipe: Recipe, given: string | undefined): void {
  const userId = currentLocalUserId();
  const recipes = readLocalRecipes(userId);
  if (recipes.some((r) => r.id === recipe.id)) throw new ApiError('This recipe is in your list already. Try again.', 409);
  const next = [recipe, ...recipes];
  if (given === undefined) {
    writeLocalRecipes(userId, next);
    return;
  }
  const record = readCopyRecord(userId);
  storeWithCopies(storageKeyForUser(userId), userId, next, {
    ...record,
    given: new Map([...record.given, [recipe.id, given]]),
  });
}

export function localImportRecipes(inputs: RecipeInput[]): VersionedRecipes {
  const userId = currentLocalUserId();
  const now = new Date().toISOString();
  // The file is untrusted JSON despite its type. Each entry is rebuilt field by field, as a new
  // recipe: an id or timestamps in the file are not kept, nor the name of a picture, which is not
  // in this browser. Untitled entries are skipped.
  const created: Recipe[] = (inputs as unknown[]).flatMap((entry) => {
    const fresh = isPlainObject(entry)
      ? { ...entry, id: undefined, photo: undefined, createdAt: now, updatedAt: now }
      : entry;
    const recipe = sanitizeRecipe(fresh, localIds(userId), now);
    return recipe ? [recipe] : [];
  });

  writeLocalRecipes(userId, [...created, ...readLocalRecipes(userId)]);
  return { recipes: created, etags: new Map() };
}

/**
 * Applies the API's sample-restore rules to localStorage. In the demo the owner's public recipes are
 * samples too, once they have been read, and those of the app that they replace or turned off are left out.
 */
export function localRestoreSampleRecipes(mode: SampleRestoreMode): SampleRestoreResult & VersionedRecipes {
  const userId = currentLocalUserId();
  const now = new Date().toISOString();
  const demo = userId === DEMO_USER_ID ? getPublicDemo() : null;
  const copies = (demo?.recipes ?? []).filter((r) => r.inDemo).map((r) => copyOf(r, userId, now));
  const before = readLocalRecipes(userId);
  const record = readCopyRecord(userId);
  const leftOut = samplesLeftOut(demo, before, record);
  const { next, restored } = restoreSamplesInList(before, mode, userId, now, copies, leftOut);
  if (copies.length === 0 && leftOut.size === 0 && record.taken.size === 0) writeLocalRecipes(userId, next);
  else {
    storeWithCopies(storageKeyForUser(userId), userId, next, {
      given: withGiven(record.given, restored),
      taken: takenAfterRestore({ before, next, leftOut, copies: record, demo, mode, userId }),
      readAt: record.readAt,
    });
  }
  return { restoredCount: restored.length, recipes: restored, etags: new Map() };
}

/** Whether the demo's list is empty only because the site's owner took what was in it. */
export function localAllTaken(): boolean {
  const userId = currentLocalUserId();
  if (userId !== DEMO_USER_ID) return false;
  const record = readCopyRecord(userId);
  return record.taken.size > 0 && readLocalRecipes(userId).length === 0 && hasTakenSamples([], record);
}

/**
 * Brings the demo's stored list up to date with the public recipes (publicCopies.ts) and with what the owner
 * did with the app's own (replacedSamples.ts), and returns it. It is read and written in one step, so what
 * the visitor did while they were loading, in any tab, is in it. `readAt` is when `offered` and `hidden` were
 * read: another tab may have stored what it read later, and that stays. Null, with nothing changed, outside
 * the demo and when the list cannot be read or stored.
 */
export function localFollowPublicRecipes(
  offered: readonly PublicRecipe[],
  readAt: number,
  scope?: FollowScope,
  hidden: readonly string[] = []
): Recipe[] | null {
  const userId = currentLocalUserId();
  if (userId !== DEMO_USER_ID) return null;
  const recipes = readStoredRecipes(userId);
  if (!recipes) return null;
  const before = readCopyRecord(userId);
  if (before.readAt > readAt) return recipes;
  const { next, given, taken } = followPublicDemo({
    recipes,
    copies: before,
    demo: { recipes: offered, hidden },
    scope,
    userId,
    now: new Date().toISOString(),
  });
  // Every change of the list is a change of what is written down too.
  const written = ({ given, taken }: Pick<CopyRecord, 'given' | 'taken'>) => stableStringify([[...given], [...taken]]);
  if (before.readAt === readAt && written({ given, taken }) === written(before)) return recipes;
  try {
    storeWithCopies(storageKeyForUser(userId), userId, next, { given, taken, readAt });
    return next;
  } catch (err) {
    // The storage is full or blocked. The visitor asked for nothing here, so they keep the list they have,
    // and the next visit tries again. Anything else is a bug and is rethrown.
    if (err instanceof BrowserStorageError) return null;
    throw err;
  }
}

/**
 * Deletes the chosen parts of the current preview user's data. For the recipes an empty list is
 * stored, not the key removed: a missing key means "first visit" and would bring the samples back.
 */
export function localDeleteAllMyData(parts: readonly DataPart[]): DeleteAllResult {
  const chosen = checkedParts(parts);
  const userId = currentLocalUserId();
  if (chosen.includes('mealPlan')) openMealPlan('browser-local', userId).forget();
  if (chosen.includes('shoppingList')) openShoppingList('browser-local', userId).forget();
  if (!chosen.includes('recipes')) return { deletedCount: 0 };
  const deletedCount = readLocalRecipes(userId).length;
  const record = readCopyRecord(userId);
  // Those that the site's owner took are deleted too: they are not to come back.
  if (record.taken.size === 0) writeLocalRecipes(userId, []);
  else storeWithCopies(storageKeyForUser(userId), userId, [], { ...record, taken: new Map() });
  return { deletedCount };
}
