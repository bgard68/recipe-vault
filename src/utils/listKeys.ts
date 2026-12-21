/**
 * A unique, stable key for each item of a read-only list whose own ids may repeat: the id plus
 * how many earlier items carried the same id ("0:a", "0:b", "1:a"). Stored ingredient ids come
 * from saved or imported data and are not guaranteed unique (see formRows.ts for the form's
 * editable rows, which get a form-only key instead). The key depends only on the ids in order,
 * so a re-render with the same list - a favorite toggled, a rating set - keeps every key, and
 * React keeps each row and anything keyed by it, such as a ticked checkbox.
 *
 * The count comes first and ends at the first ':', so two different (id, count) pairs can never
 * produce the same key, whatever characters the ids contain.
 */
export function occurrenceKeys(ids: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    return `${n}:${id}`;
  });
}
