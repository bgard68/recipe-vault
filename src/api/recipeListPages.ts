// Reads the whole recipe list a page at a time: GET /api/recipes?limit=N&continuation=TOKEN.
// Kept apart from recipesHttp.ts (which reads Vite's import.meta.env and the sign-in state) so
// the paging loop can be tested with a scripted page source.
import type { Recipe, StorageMode } from '../types/recipe.ts';
import { parseEtagMap } from './recipeVersions.ts';

/** Recipes asked for per page. The API caps it; a smaller page than asked is fine. */
export const RECIPE_PAGE_SIZE = 100;

// A continuation token is opaque to the client, but it is untrusted input that goes back into a
// URL: anything that is not a non-empty string of sane length is refused, not sent.
const MAX_CONTINUATION_LENGTH = 8192;

/** One page as the API sends it. continuationToken is absent from an API without paging. */
export interface RecipeListPage {
  storage: Exclude<StorageMode, 'browser-local'>;
  recipes: Recipe[];
  etags?: unknown;
  continuationToken?: unknown;
}

/** The whole list, every page merged. */
export interface RecipeList {
  storage: Exclude<StorageMode, 'browser-local'>;
  recipes: Recipe[];
  etags: Map<string, string>;
}

/** Thrown when the API's paging cannot be followed; the list shown would be incomplete. */
export class IncompleteListError extends Error {
  /** `reason`: for the console, where the error is logged; the user can do nothing with it. */
  constructor(readonly reason: string) {
    super('Could not load your whole recipe list. Please try again.');
    this.name = 'IncompleteListError';
  }
}

/** The URL of the page after `continuation`, or of the first page when it is null. */
export function recipeListUrl(baseUrl: string, continuation: string | null): string {
  const query = new URLSearchParams({ limit: String(RECIPE_PAGE_SIZE) });
  if (continuation !== null) query.set('continuation', continuation);
  return `${baseUrl}/api/recipes?${query.toString()}`;
}

/** The next page's token, or null at the end (null or absent). Throws on a malformed token. */
export function parseContinuationToken(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CONTINUATION_LENGTH) {
    throw new IncompleteListError('the service sent a malformed page token');
  }
  return value;
}

/**
 * Fetches every page through fetchPage and merges them, versions included. Stops at the first
 * page without a token. A token seen before would loop for ever, so it throws instead. A recipe
 * on two pages (moved by an edit between reads) appears once, as last read.
 *
 * Known gap, not detected: the list is newest `updatedAt` first, so a recipe edited or created
 * on another device while the pages are being read moves to the front, ahead of the
 * continuation, and is missed if it had not been read yet. The client cannot see this without
 * an extra read on every load, so it is left: the next load shows it, and acting on a stale
 * recipe gets a 412 or 404 that reloads or removes it.
 */
export async function loadAllRecipePages(
  fetchPage: (continuation: string | null) => Promise<RecipeListPage>
): Promise<RecipeList> {
  const byId = new Map<string, Recipe>();
  const etags = new Map<string, string>();
  const seen = new Set<string>();
  let continuation: string | null = null;

  for (;;) {
    const page = await fetchPage(continuation);
    for (const recipe of page.recipes) byId.set(recipe.id, recipe);
    for (const [id, etag] of parseEtagMap(page.etags)) etags.set(id, etag);

    const next = parseContinuationToken(page.continuationToken);
    if (next === null) return { storage: page.storage, recipes: [...byId.values()], etags };
    if (seen.has(next)) throw new IncompleteListError('the service repeated a page');
    seen.add(next);
    continuation = next;
  }
}
