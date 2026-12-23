// How far the user is with each recipe: what is ticked, and the chosen servings. Kept in this
// page's memory only, never in browser storage, the address or the API.

export type CookingPart = 'ingredients' | 'steps';

/** The ticked rows of one list, with the rows as they were when they were ticked. */
export interface Ticks {
  rows: readonly string[];
  ticked: ReadonlySet<number>;
}

interface CookingProgress {
  /** The servings the recipe was written for. Another number is another recipe: nothing is kept. */
  recipeServings: number;
  /** The chosen servings; undefined until the user chooses. */
  servings?: number;
  ingredients?: Ticks;
  steps?: Ticks;
}

const NOTHING_TICKED: ReadonlySet<number> = new Set();

const occurrences = (rows: readonly string[], row: string) => rows.filter((other) => other === row).length;

/**
 * Which of `rows` are ticked. After an edit a tick follows its row's own text, wherever that is
 * now, and goes when the text was changed or removed. A row that occurs more than once ('Stir')
 * keeps its ticks only while the whole list is the same: otherwise nothing tells which is which.
 */
export function tickedRows(ticks: Ticks | undefined, rows: readonly string[]): ReadonlySet<number> {
  if (!ticks) return NOTHING_TICKED;
  const { rows: before, ticked } = ticks;
  if (before.length === rows.length && before.every((row, index) => row === rows[index])) return ticked;
  const isSingle = (row: string) => occurrences(before, row) === 1 && occurrences(rows, row) === 1;
  return new Set([...ticked].filter((index) => isSingle(before[index])).map((index) => rows.indexOf(before[index])));
}

/** Follows the pattern of useSyncExternalStore: what `progressOf` returns changes only by an update. */
export class CookingMemory {
  private readonly recipes = new Map<string, CookingProgress>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  progressOf(recipeId: string, recipeServings: number): CookingProgress | undefined {
    const progress = this.recipes.get(recipeId);
    return progress?.recipeServings === recipeServings ? progress : undefined;
  }

  setServings(recipeId: string, recipeServings: number, servings: number): void {
    this.update(recipeId, recipeServings, { servings });
  }

  setTicks(recipeId: string, recipeServings: number, part: CookingPart, ticks: Ticks): void {
    this.update(recipeId, recipeServings, { [part]: ticks });
  }

  readonly forgetAll = (): void => {
    this.recipes.clear();
    this.announce();
  };

  private update(recipeId: string, recipeServings: number, change: Partial<CookingProgress>) {
    this.recipes.set(recipeId, { ...this.progressOf(recipeId, recipeServings), ...change, recipeServings });
    this.announce();
  }

  private announce() {
    for (const listener of this.listeners) listener();
  }
}
