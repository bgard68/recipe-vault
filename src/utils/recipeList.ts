import type { Recipe } from '../types/recipe';

/**
 * The list with `saved` at the top, each recipe once. A create or import repeated with its
 * idempotency key answers with recipes that may be in the list already; those are replaced.
 */
export function withSavedFirst(list: readonly Recipe[], saved: readonly Recipe[]): Recipe[] {
  const ids = new Set(saved.map((r) => r.id));
  return [...saved, ...list.filter((r) => !ids.has(r.id))];
}
