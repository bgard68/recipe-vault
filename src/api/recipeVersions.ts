// The version (entity tag) of each recipe as last read from the API, kept beside the recipe list
// rather than inside the Recipe objects, which mirror the stored document. A PUT or DELETE sends
// the version back in If-Match, so the API refuses it (412) when someone else changed the recipe
// since, instead of the later write silently overwriting the earlier one.
import { parseEtag } from './authenticatedFetch.ts';

const MAX_RECIPE_ID_LENGTH = 200;

/**
 * Reads the `etags` object of a list, import or restore response: recipe id -> entity tag.
 * Untrusted input. Anything that is not a plain object (an older API sends none) gives an empty
 * map, meaning "no versions known"; entries with a malformed id or tag are left out.
 */
export function parseEtagMap(value: unknown): Map<string, string> {
  const result = new Map<string, string>();
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return result;
  for (const [id, raw] of Object.entries(value)) {
    const etag = parseEtag(raw);
    if (etag && id.length > 0 && id.length <= MAX_RECIPE_ID_LENGTH) result.set(id, etag);
  }
  return result;
}

/** A mutable map of recipe id -> entity tag. One instance per signed-in recipe list. */
export class RecipeVersions {
  private readonly versions = new Map<string, string>();

  /** The known version of the recipe, or undefined when none is known. */
  get(id: string): string | undefined {
    return this.versions.get(id);
  }

  /** Records a version; a null etag (the response had none) forgets the old one, now stale. */
  set(id: string, etag: string | null): void {
    if (etag) this.versions.set(id, etag);
    else this.versions.delete(id);
  }

  delete(id: string): void {
    this.versions.delete(id);
  }

  /** Records every version in the map, keeping the others. */
  merge(etags: ReadonlyMap<string, string>): void {
    for (const [id, etag] of etags) this.versions.set(id, etag);
  }

  /**
   * Records the version of each recipe from etags, forgetting any older version of a recipe
   * that etags has none for (an import or restore that replaced it from an older API).
   */
  recordEach(recipes: readonly { id: string }[], etags: ReadonlyMap<string, string>): void {
    for (const r of recipes) this.set(r.id, etags.get(r.id) ?? null);
  }

  /** Replaces everything: after a full reload of the list. */
  replaceAll(etags: ReadonlyMap<string, string>): void {
    this.versions.clear();
    this.merge(etags);
  }

  clear(): void {
    this.versions.clear();
  }

  get size(): number {
    return this.versions.size;
  }
}
