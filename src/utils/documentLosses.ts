// What of the user's changes is missing after they were made again on a version that somebody else
// saved. A change that finds the document full may leave it as it is, which looks the same as a
// change that is already in it. So this looks at the rows instead of asking the change.
import type { Replay } from './documentChange';
import type { DocumentKind, NamedRow } from './kitchenSanitize';
import { shorten } from './pastedText';

export interface DocumentLosses {
  /** Rows the user added that found no room. */
  rows: readonly NamedRow[];
  /** The ids of stored rows that were removed to make room, without the view that added knowing. */
  replaced: readonly string[];
  /** Why a change was not made, or not kept, for the user; or null. */
  refusal: string | null;
}

export const NO_LOSSES: DocumentLosses = { rows: [], replaced: [], refusal: null };

export const hasLosses = ({ rows, replaced, refusal }: DocumentLosses): boolean =>
  rows.length > 0 || replaced.length > 0 || refusal !== null;

/**
 * The losses after a replay. `before` is what the user saw and the stored version it was made of,
 * `after` what the replay made of it. `earlier` losses stay, except a row that has found room since.
 */
export function findLosses<T>(
  kind: DocumentKind<T>,
  before: { base: T; shown: T },
  after: Replay<T>,
  earlier: DocumentLosses
): DocumentLosses {
  const known = new Set(kind.rows(before.base).map(({ id }) => id));
  // With room all the time, a row is missing because somebody removed it.
  const added = after.wasFull ? kind.rows(before.shown).filter(({ id }) => !known.has(id)) : [];
  const keptIds = new Set(kind.rows(after.value).map(({ id }) => id));
  const rows = [...earlier.rows, ...added].filter(({ id }) => !keptIds.has(id));
  // A row that was gone from what the user saw had been removed there already, and told then.
  const shownIds = new Set(kind.rows(before.shown).map(({ id }) => id));
  const replaced = kind.replacedText ? after.replaced.filter((id) => shownIds.has(id) || !known.has(id)) : [];
  // The rows' own message says that it is full, and what that cost.
  const told = after.refusal === null || (rows.length > 0 && after.refusal === kind.full.message);
  return {
    rows,
    replaced: [...earlier.replaced, ...replaced].filter((id) => !keptIds.has(id)),
    refusal: told
      ? earlier.refusal
      : `The ${kind.name} was changed elsewhere, and one of your changes was not kept. ${after.refusal}`,
  };
}

const NAMES_SHOWN = 3;
const NAME_LENGTH = 60;

const shortName = (name: string) => (name.length > NAME_LENGTH ? `${shorten(name, NAME_LENGTH)}...` : name);

function nameList(rows: readonly NamedRow[]): string {
  // One name more is shorter than "and 1 more".
  const shown = rows.length === NAMES_SHOWN + 1 ? rows.length : NAMES_SHOWN;
  const names = rows.slice(0, shown).map(({ name }) => shortName(name));
  const more = rows.length - names.length;
  const last = more > 0 ? `${more} more` : names.pop();
  return names.length > 0 ? `${names.join(', ')} and ${last}` : `${last}`;
}

/** The losses for the user, or null when there are none. */
export function lossesText(
  { name, rowsName, replacedText }: Pick<DocumentKind<unknown>, 'name' | 'rowsName' | 'replacedText'>,
  { rows, replaced, refusal }: DocumentLosses
): string | null {
  const told: string[] = [];
  if (rows.length > 0) {
    const what = rows.length === 1 ? 'this was' : `${rows.length} ${rowsName} were`;
    // Without the limit: the shopping list shows several stored items as one row.
    told.push(`The ${name} is full, so ${what} not added: ${nameList(rows)}.`);
  }
  if (replacedText && replaced.length > 0) told.push(replacedText(replaced.length));
  if (refusal !== null) told.push(refusal);
  return told.length > 0 ? told.join(' ') : null;
}
