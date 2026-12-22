/**
 * Every write of the current session that can land a recipe while it runs; delete-all waits until
 * all are false. A write left running by an ended session is not counted.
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
