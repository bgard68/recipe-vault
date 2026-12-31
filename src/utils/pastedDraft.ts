import type { PastedRecipeResult } from '../types/pastedRecipe';
import type { RecipeFormFields } from './buildRecipeInput';
import { makeId } from './format';

/** The draft read from a pasted recipe. */
export type PastedDraft = Extract<PastedRecipeResult, { ok: true }>['draft'];

/** The form fields a draft fills in: only the ones the draft has something for. */
export type DraftFields = Partial<Omit<RecipeFormFields, 'rating' | 'favorite'>>;

/** What each field a draft can fill is called on the form, for the question before replacing. */
const FIELD_NAMES: ReadonlyArray<readonly [keyof DraftFields, string]> = [
  ['title', 'title'],
  ['description', 'description'],
  ['category', 'category'],
  ['difficulty', 'difficulty'],
  ['prepTime', 'prep time'],
  ['cookTime', 'cook time'],
  ['servings', 'servings'],
  ['tagsInput', 'tags'],
  ['imageUrl', 'photo URL'],
  ['sourceUrl', 'source URL'],
  ['ingredients', 'ingredients'],
  ['steps', 'steps'],
  ['notes', "chef's notes"],
];

/**
 * A field's value as one comparable string, '' when it holds nothing: surrounding spaces,
 * blank rows and ingredient ids do not count. A row with only a quantity does count, although
 * Save would drop it, because the user typed it.
 */
function contentOf(value: DraftFields[keyof DraftFields]): string {
  if (!Array.isArray(value)) return (value ?? '').trim();
  const rows = value
    .map((row) => (typeof row === 'string' ? [row] : [row.amount, row.unit, row.item]))
    .map((cells) => cells.map((cell) => cell.trim()))
    .filter((cells) => cells.some(Boolean));
  return rows.length ? JSON.stringify(rows) : '';
}

/**
 * The draft as raw form values. Fields the draft lacks or holds nothing for are left out, so
 * the form keeps what it has. The fields are copied by name, so nothing else a draft might carry
 * reaches the form, and each ingredient gets a fresh id, as one typed by hand does.
 */
export function draftToFormFields(draft: PastedDraft): DraftFields {
  const fields: DraftFields = {
    title: draft.title,
    description: draft.description,
    category: draft.category,
    difficulty: draft.difficulty,
    prepTime: draft.prepTime?.toString(),
    cookTime: draft.cookTime?.toString(),
    servings: draft.servings?.toString(),
    tagsInput: draft.tags?.join(', '),
    imageUrl: draft.imageUrl,
    sourceUrl: draft.sourceUrl,
    ingredients: draft.ingredients?.map(({ amount, unit, item }) => ({
      id: makeId('ing'),
      amount,
      unit,
      item,
    })),
    steps: draft.steps,
    notes: draft.notes,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => contentOf(value) !== ''));
}

/**
 * The form without what the last paste left in it: a field that still holds the pasted value
 * goes back to the one the form opened with, so a second recipe does not mix with the first.
 * A pasted value the user edited since is theirs and stays.
 */
export function withoutPasted(
  current: RecipeFormFields,
  pasted: DraftFields,
  opened: RecipeFormFields
): RecipeFormFields {
  const untouched = FIELD_NAMES.filter(
    ([key]) => pasted[key] !== undefined && contentOf(current[key]) === contentOf(pasted[key])
  );
  return { ...current, ...Object.fromEntries(untouched.map(([key]) => [key, opened[key]])) };
}

/**
 * The part of a draft that changes the form. A value the user had already typed the same stays
 * theirs, so the next paste does not take it away.
 */
export function changedByDraft(draft: DraftFields, current: RecipeFormFields): DraftFields {
  const changed = FIELD_NAMES.filter(
    ([key]) => draft[key] !== undefined && contentOf(draft[key]) !== contentOf(current[key])
  );
  return Object.fromEntries(changed.map(([key]) => [key, draft[key]]));
}

const NUMBER_FIELDS: ReadonlySet<keyof DraftFields> = new Set(['prepTime', 'cookTime', 'servings'] as const);

const CHOICE_FIELDS: ReadonlySet<keyof DraftFields> = new Set(['category', 'difficulty'] as const);

const LIST_FIELDS: ReadonlySet<keyof DraftFields> = new Set(['ingredients', 'steps'] as const);

/** The fields, by name, that hold something the pasted recipe did not give and a reader may miss. */
export interface NotFromDraft {
  /** Category and difficulty still showing the choice the form opened with. */
  defaultChoices: string[];
  /** Times and servings still showing the number the form opened with. */
  defaultNumbers: string[];
  /** Lists the user entered or edited, which stay because the draft has none. */
  keptLists: string[];
}

/** What the form would show beside this draft without it coming from the recipe. */
export function notFromDraft(
  draft: DraftFields,
  current: RecipeFormFields,
  opened: RecipeFormFields
): NotFromDraft {
  const missing = FIELD_NAMES.filter(([key]) => draft[key] === undefined);
  const isOpeningValue = (key: keyof DraftFields) => contentOf(current[key]) === contentOf(opened[key]);
  const defaultsAmong = (fields: ReadonlySet<keyof DraftFields>) =>
    missing.filter(([key]) => fields.has(key) && isOpeningValue(key)).map(([, name]) => name);
  return {
    defaultChoices: defaultsAmong(CHOICE_FIELDS),
    defaultNumbers: defaultsAmong(NUMBER_FIELDS),
    keptLists: missing
      .filter(([key]) => LIST_FIELDS.has(key) && !isOpeningValue(key) && contentOf(current[key]) !== '')
      .map(([, name]) => name),
  };
}

/**
 * The names of the fields where filling in the draft would throw away something the user
 * entered: the field holds a value, not the one the form opened with, and the draft differs.
 */
export function overwrittenFieldNames(
  draft: DraftFields,
  current: RecipeFormFields,
  opened: RecipeFormFields
): string[] {
  return FIELD_NAMES.filter(([key]) => {
    if (draft[key] === undefined) return false;
    const now = contentOf(current[key]);
    return now !== '' && now !== contentOf(opened[key]) && now !== contentOf(draft[key]);
  }).map(([, name]) => name);
}
