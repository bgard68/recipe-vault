import { API_ATTEMPT_TIMEOUT_MS } from '../api/retryPolicy';
import { isDomException } from './errors';

/** How many writes each user has sent that are still unanswered, whichever session sent them. */
const unanswered = new Map<string, number>();
const listeners = new Set<() => void>();

function countWrite(userId: string, change: 1 | -1): void {
  const count = (unanswered.get(userId) ?? 0) + change;
  if (count > 0) unanswered.set(userId, count);
  else unanswered.delete(userId);
  for (const listener of listeners) listener();
}

/**
 * Runs a write that can bring a recipe back, counting it as the user's until it is answered or
 * given up on. Unlike the flags below, the count outlives the session: a user who signs out and
 * in again while a save runs must not have it land after a delete-all. Without a user (nobody is
 * signed in) nothing is counted.
 */
export async function trackWrite<T>(userId: string | undefined, write: () => Promise<T>): Promise<T> {
  if (userId === undefined) return await write();
  countWrite(userId, 1);
  try {
    return await write();
  } finally {
    countWrite(userId, -1);
  }
}

/**
 * As trackWrite, for a write that is aborted when its session ends (an import). The abort reaches
 * the caller at once and hides the answer, but the server may already have the request and save it,
 * so the write keeps counting for the time any attempt is given to answer. That is an estimate: a
 * server that takes longer can still save it afterwards. An abort while the session is current
 * means that the app itself is closing, and nobody is left to wait.
 */
export async function trackAbortableWrite<T>(
  userId: string | undefined,
  isSessionCurrent: () => boolean,
  write: () => Promise<T>
): Promise<T> {
  return await trackWrite(userId, async () => {
    try {
      return await write();
    } catch (err) {
      if (userId !== undefined && !isSessionCurrent() && isDomException(err, 'AbortError')) {
        // Counted before trackWrite stops counting it, so there is no moment between the two.
        countWrite(userId, 1);
        setTimeout(() => countWrite(userId, -1), API_ATTEMPT_TIMEOUT_MS);
      }
      throw err;
    }
  });
}

/** True while a write this user sent, in this session or an earlier one, is unanswered. */
export const hasUnansweredWrite = (userId: string | undefined): boolean =>
  userId !== undefined && unanswered.has(userId);

/** Calls `listener` whenever a write starts or ends; returns the way to stop. */
export function subscribeToWrites(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Every write of the current session that can land a recipe while it runs; delete-all waits until
 * all are false. A write left running by an ended session is not counted here: trackWrite counts a
 * save, a duplicate or a samples restore, and trackAbortableWrite an import.
 */
export interface WritesInFlight {
  /** A recipe form save (useRecipeMutations). */
  saving: boolean;
  /** A save-conflict resolution (useRecipeMutations). */
  resolving: boolean;
  /** A recipe duplicate (useRecipeMutations). */
  duplicating: boolean;
  /** A JSON import (useImportExport). */
  importing: boolean;
  /** A sample-recipe restore (useRestoreSamples). */
  restoringSamples: boolean;
}

/**
 * True while any write is in flight. A write that lands after delete-all would bring its recipe
 * back, so delete-all is held back until this is false.
 */
export const anyWriteInFlight = ({ saving, resolving, duplicating, importing, restoringSamples }: WritesInFlight): boolean =>
  saving || resolving || duplicating || importing || restoringSamples;
