// What "Delete my data" can delete: the three parts, and the words for each combination of them.

/** Every part, in the order it is shown and sent. The names are the API's (`?parts=`). */
export const DATA_PARTS = ['recipes', 'mealPlan', 'shoppingList'] as const;

export type DataPart = (typeof DATA_PARTS)[number];
/** The parts that are one document each (see useUserDocument). */
export type DocumentPart = Exclude<DataPart, 'recipes'>;
/** How much each part holds; left out while that is not known. */
export type PartCounts = Partial<Record<DataPart, number>>;

/**
 * The chosen parts, each once and in the usual order. Throws when there is none, or one that is
 * not a part: a delete never falls back on something the user did not choose.
 */
export function checkedParts(parts: readonly DataPart[]): DataPart[] {
  const checked = DATA_PARTS.filter((part) => parts.includes(part));
  if (checked.length === 0 || parts.some((part) => !DATA_PARTS.includes(part))) {
    throw new Error('Choose what to delete first.');
  }
  return checked;
}

/** Whether an answer's `deletedParts` (untrusted) names the chosen parts, none missing and none more. */
export function isExactly(chosen: readonly DataPart[], answered: unknown): boolean {
  const asked = checkedParts(chosen);
  return Array.isArray(answered) && answered.length === asked.length && asked.every((part) => answered.includes(part));
}

/** The choice after the box of `part` was pressed. */
export function togglePart(chosen: readonly DataPart[], part: DataPart): DataPart[] {
  return DATA_PARTS.filter((p) => (p === part) !== chosen.includes(p));
}

/** What a delete may have to wait for. */
export interface DeleteWaits {
  /** A write that can bring a recipe back is still in flight. */
  waitingForWrites: boolean;
  /** The recipe list is loading. */
  waitingForLoad: boolean;
  /** The documents with a change that is still being saved. */
  savingDocuments: readonly DocumentPart[];
}

/** What the delete of these parts waits for now, or null. The parts not chosen do not matter. */
export function waitReason(chosen: readonly DataPart[], waits: DeleteWaits): 'saves' | 'recipes' | null {
  const recipes = chosen.includes('recipes');
  if ((recipes && waits.waitingForWrites) || waits.savingDocuments.some((part) => chosen.includes(part))) return 'saves';
  return recipes && waits.waitingForLoad ? 'recipes' : null;
}

const NAMES: Record<DataPart, string> = { recipes: 'recipes', mealPlan: 'meal plan', shoppingList: 'shopping list' };

/** The delete button's words, which say what it will delete. */
export function deleteButtonLabel(chosen: readonly DataPart[]): string {
  if (chosen.length === DATA_PARTS.length) return 'Delete everything';
  const names = DATA_PARTS.filter((part) => chosen.includes(part)).map((part) => NAMES[part]);
  return names.length === 0 ? 'Delete' : `Delete ${names.join(' and ')}`;
}

/**
 * The success toast. The count is of recipes, and shown only when it covers the whole run: after
 * an earlier attempt failed part-way, the server's count is only what the last attempt deleted.
 */
export function deletedMessage(
  count: number | null,
  wholeRun: boolean,
  parts: readonly DataPart[] = ['recipes']
): string {
  const recipes = count === null || !wholeRun ? 'all your recipes' : `${count} recipe${count === 1 ? '' : 's'}`;
  const plan = parts.includes('mealPlan');
  const list = parts.includes('shoppingList');
  if (!parts.includes('recipes')) {
    return `Deleted your ${[plan && NAMES.mealPlan, list && NAMES.shoppingList].filter(Boolean).join(' and ')}`;
  }
  if (plan && list) return `Deleted ${recipes}, your meal plan and your shopping list`;
  if (plan) return `Deleted ${recipes} and your meal plan`;
  return list ? `Deleted ${recipes} and your shopping list` : `Deleted ${recipes}`;
}
