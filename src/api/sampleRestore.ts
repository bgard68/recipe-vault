// Pure rules for restoring the sample recipes in browser-preview mode, kept apart from
// recipesApi.ts (which needs MSAL and Vite's import.meta.env) so Node's test runner can load them.
import { samplesFor } from '../data/demoRecipes.ts';
import type { Recipe } from '../types/recipe.ts';

/**
 * How to restore the sample recipes:
 * - 'missing' adds back the samples the user deleted and leaves edited samples alone;
 * - 'reset' also puts edited samples back to the original.
 * Recipes the user created are never touched in either mode.
 */
export type SampleRestoreMode = 'missing' | 'reset';

export interface SampleRestoreResult {
  restoredCount: number;
  /** The sample recipes that were added or reset. */
  recipes: Recipe[];
}

// Browser-preview data saved before the samples took the API's "seed-" ids still holds "demo-"
// ids. They are the same recipes, so they count as present (and are replaced on reset) instead
// of being duplicated.
const LEGACY_SAMPLE_PREFIX = 'demo-';
const SAMPLE_PREFIX = 'seed-';

/** The sample id a recipe id stands for: "demo-x" maps to "seed-x", any other id to itself. */
export function canonicalSampleId(id: string): string {
  return id.startsWith(LEGACY_SAMPLE_PREFIX) ? SAMPLE_PREFIX + id.slice(LEGACY_SAMPLE_PREFIX.length) : id;
}

/** Every id a sample may have had in a list: canonicalSampleId the other way round. */
export function sampleIdForms(sampleId: string): string[] {
  return sampleId.startsWith(SAMPLE_PREFIX)
    ? [sampleId, LEGACY_SAMPLE_PREFIX + sampleId.slice(SAMPLE_PREFIX.length)]
    : [sampleId];
}

/** A copy of a sample as a recipe that the user gets now. */
export function sampleFor(sample: Recipe, userId: string, now: string): Recipe {
  return {
    ...sample,
    tags: [...sample.tags],
    ingredients: sample.ingredients.map((i) => ({ ...i })),
    steps: [...sample.steps],
    userId,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Applies a sample restore to a recipe list; returns the new list and the restored samples. `more` are
 * samples that the app does not come with; `leftOut` are ids of its own that are not restored.
 */
export function restoreSamplesInList(
  current: Recipe[],
  mode: SampleRestoreMode,
  userId: string,
  now: string,
  more: readonly Recipe[] = [],
  leftOut: ReadonlySet<string> = new Set()
): { next: Recipe[]; restored: Recipe[] } {
  const samples = [...samplesFor(userId).filter(({ id }) => !leftOut.has(id)), ...more];
  const sampleIds = new Set(samples.map((r) => r.id));
  const presentSampleIds = new Set(
    current.map((r) => canonicalSampleId(r.id)).filter((id) => sampleIds.has(id))
  );
  const restored = samples
    .filter((s) => mode === 'reset' || !presentSampleIds.has(s.id))
    .map((s) => sampleFor(s, userId, now));
  const restoredIds = new Set(restored.map((r) => r.id));
  const kept = current.filter((r) => !restoredIds.has(canonicalSampleId(r.id)));
  return { next: [...restored, ...kept], restored };
}
