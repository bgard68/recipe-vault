/**
 * The recipes this tab is saving, rating or deleting, by id. A refresh of the list watches it: a
 * read made beside such a change can show the recipe from before it, after it or not at all, so
 * the refresh leaves that recipe to the change.
 */
export class RecipeChanges {
  private readonly running = new Map<string, number>();
  private readonly watches = new Set<Set<string>>();

  /** Runs a change of the recipe. Without an id it is a new one, which has nothing to protect yet. */
  async during<T>(id: string | undefined, change: () => Promise<T>): Promise<T> {
    if (id === undefined) return await change();
    this.running.set(id, (this.running.get(id) ?? 0) + 1);
    for (const ids of this.watches) ids.add(id);
    try {
      return await change();
    } finally {
      const left = (this.running.get(id) ?? 1) - 1;
      if (left > 0) this.running.set(id, left);
      else this.running.delete(id);
    }
  }

  /** `ids` has every recipe that is being changed now or at any later time until `stop`. */
  watch(): { ids: ReadonlySet<string>; stop: () => void } {
    const ids = new Set(this.running.keys());
    this.watches.add(ids);
    return { ids, stop: () => void this.watches.delete(ids) };
  }
}
