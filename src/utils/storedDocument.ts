// A document as its store has it, which a later version of the app may have written. A save replaces
// the whole document, so whatever DocumentKind.read left out would be lost. Fields this version
// does not know are kept apart here, where no view sees them, and go back with the next save.
// Anything else that was left out makes the document incomplete, and it is not saved at all.
import { isBlank, type DocumentKind } from './kitchenSanitize';

type Fields = Readonly<Record<string, unknown>>;

export interface UnknownFields {
  /** The document's own. */
  own: Fields;
  /** Each row's, by its id. */
  rows: ReadonlyMap<string, Fields>;
}

export interface ReadDocument<T> {
  value: T;
  /** Left out when there are none. */
  unknown?: UnknownFields;
  /** `value` lacks something stored that cannot be sent back, so it must not be saved. */
  incomplete?: true;
}

/** For one row, as JSON: more than a few short fields need. */
const MAX_UNKNOWN_LENGTH = 2_000;

/** Whether it comes out of JSON as it went in: 1e999 would become null, a very long number rounded. */
const isExactNumber = (value: number) => Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));

const isSimple = (value: unknown) =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && isExactNumber(value));

/**
 * The fields of `raw` that `known` does not have, or null when they cannot be kept. Only simple
 * values and lists of them are, so nothing here is nested. Names that every object has, such as
 * __proto__ and constructor, are not.
 */
function unknownFields(raw: Fields, known: Fields): Fields | null {
  const names = new Set(Object.keys(known));
  const fields = Object.entries(raw).filter(([name]) => !names.has(name));
  const usable = fields.every(
    ([name, value]) => !(name in Object.prototype) && (Array.isArray(value) ? value.every(isSimple) : isSimple(value))
  );
  return usable && JSON.stringify(fields).length <= MAX_UNKNOWN_LENGTH ? Object.fromEntries(fields) : null;
}

/**
 * False when `read` lost something of a field: a longer text, more sources, a list or an object in
 * place of a simple value, a number in place of a text. A missing field, null or a simple value
 * where a list or a yes/no belongs is damage, which a save repairs.
 */
function isWhole(raw: unknown, read: unknown): boolean {
  // By length, because half a character is replaced by a sign of the same length.
  if (typeof raw === 'string') return typeof read !== 'string' || raw.length === read.length;
  if (raw === undefined || raw === null) return true;
  // `read` makes any text field that holds no text ''.
  if (typeof raw !== 'object') return typeof read !== 'string';
  if (!Array.isArray(raw)) return false;
  const used = raw.filter((value) => !(typeof value === 'string' && isBlank(value)));
  return Array.isArray(read) && used.length === read.length && used.every((value, i) => isWhole(value, read[i]));
}

/** A document from untrusted data; null when it is no such document at all, as DocumentKind.read. */
export function readDocument<T>(kind: DocumentKind<T>, stored: unknown): ReadDocument<T> | null {
  const value = kind.read(stored);
  if (value === null) return null;
  // `read` has checked that `stored` is an object with that list. It keeps the order, so with as
  // many rows as stored, none was left out and each one is an object.
  const rawRows = (stored as Fields)[kind.listField] as Fields[];
  const readRows = (value as Fields)[kind.listField] as (Fields & { id: string })[];
  const incomplete = { value, incomplete: true } as const;
  const own = unknownFields(stored as Fields, value as Fields);
  if (own === null || rawRows.length !== readRows.length) return incomplete;

  const rows = new Map<string, Fields>();
  for (const [i, row] of readRows.entries()) {
    const fields = unknownFields(rawRows[i], row);
    if (fields === null || !Object.entries(row).every(([name, read]) => isWhole(rawRows[i][name], read))) return incomplete;
    if (Object.keys(fields).length > 0) rows.set(row.id, fields);
  }
  return rows.size > 0 || Object.keys(own).length > 0 ? { value, unknown: { own, rows } } : { value };
}

/** What to store: the document, with the unknown fields it was read with. */
export function withUnknownFields<T>(kind: DocumentKind<T>, value: T, unknown: UnknownFields | undefined): unknown {
  if (!unknown) return value;
  const rows = (value as Fields)[kind.listField] as (Fields & { id: string })[];
  return { ...unknown.own, [kind.listField]: rows.map((row) => ({ ...unknown.rows.get(row.id), ...row })) };
}
