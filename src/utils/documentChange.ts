import { reportError } from './errors';
import { deepFreeze, sameValue, type DocumentKind } from './kitchenSanitize';

export type DocumentChange<T> = (current: T) => T;

/** The changed document, or why the change cannot be kept, for the user. */
export type ChangeResult<T> = { value: T; refusal: null } | { value: null; refusal: string };

function result<T>(kind: DocumentKind<T>, next: T): ChangeResult<T> {
  const refusal = kind.refusal(next);
  if (refusal !== null) return { value: null, refusal };
  // A frozen copy with only the document's own fields, so that values can be compared.
  return { value: deepFreeze(kind.read(next) ?? kind.empty), refusal: null };
}

/**
 * Makes a new change. Throws, for the developer, when it does not leave its own result alone:
 * it would then do its work twice after a save whose answer was lost.
 */
export function applyChange<T>(kind: DocumentKind<T>, change: DocumentChange<T>, current: T): ChangeResult<T> {
  const first = result(kind, change(current));
  if (first.refusal === null) {
    const second = result(kind, change(first.value));
    if (!sameValue(second.value, first.value)) {
      throw new Error('A change must do nothing when it is applied again. Make ids before calling update.');
    }
  }
  return first;
}

export interface Replay<T> {
  value: T;
  /** The changes that are in it. */
  kept: DocumentChange<T>[];
  /** Why the last change that is not in it was refused, or null. */
  refusal: string | null;
  /** Whether one of them found, or left, no room: it may then be in the document only in part. */
  wasFull: boolean;
  /** The ids of rows that made room for others. */
  replaced: string[];
}

/** The rows a change took out while it put others in. Taking out only is what the user asked for. */
function replacedRows<T>(kind: DocumentKind<T>, before: T, after: T): string[] {
  const idsOf = (value: T) => new Set(kind.rows(value).map(({ id }) => id));
  const [had, has] = [idsOf(before), idsOf(after)];
  return [...has].some((id) => !had.has(id)) ? [...had].filter((id) => !has.has(id)) : [];
}

/** Makes the changes again, oldest first, on a version that somebody else saved. Never throws. */
export function replayChanges<T>(kind: DocumentKind<T>, changes: readonly DocumentChange<T>[], onto: T): Replay<T> {
  const replay: Replay<T> = { value: onto, kept: [], refusal: null, wasFull: false, replaced: [] };
  for (const change of changes) {
    const { value, refusal } = reapplyChange(kind, change, replay.value);
    if (value === null) {
      replay.refusal = refusal;
    } else {
      replay.replaced.push(...replacedRows(kind, replay.value, value));
      replay.value = value;
      replay.kept.push(change);
    }
    replay.wasFull ||= kind.rows(replay.value).length >= kind.full.max;
  }
  return replay;
}

function reapplyChange<T>(kind: DocumentKind<T>, change: DocumentChange<T>, current: T): ChangeResult<T> {
  try {
    return result(kind, change(current));
  } catch (err) {
    // The change is a view's code, which may throw anything on a version it was not made on (say,
    // one without the row it changes). Kept, it would block every later save.
    reportError(`Apply a change to the ${kind.name} again`, err);
    return { value: null, refusal: 'What it changed is no longer there.' };
  }
}
