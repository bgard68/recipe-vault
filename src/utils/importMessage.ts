// What the user is told when an import ends: how many recipes were imported, how many were not
// and why, and what to do about the rest. Pure text; useImportExport shows it.
import {
  ApiError,
  asksForLongWait,
  isKeyedSaveStillRunning,
  requestErrorMessage,
  RequestTimeoutError,
  SignInNotRenewedError,
} from './errors';
import { droppedLinksNote } from './format';
import type { ImportChunk, ImportEntry } from './importPlan';

/** How an import ended. */
export interface ImportOutcome {
  /** Recipes in the file that could be imported (those with a title). */
  total: number;
  /** Recipes the user left out because the list already had them; not in `total`. */
  skipped?: number;
  /** This went on with an earlier import of the file, so the list may have changed since the skip. */
  repeated?: boolean;
  imported: number;
  /** http links left out of the imported recipes. */
  droppedLinks: number;
  tooLarge: ImportEntry[];
  /** The error that stopped the import, and the chunk it stopped at; null when none did. */
  failure: { error: unknown; chunk: ImportChunk } | null;
}

const PICK_EXPORTED = 'Choose a file you saved with “Export recipes”.';

/** When the file is not JSON (or was cut off), or is JSON without a list of recipes. */
export const NOT_A_BACKUP = `Nothing was imported: that file isn't a RecipeVault backup, or it is damaged. ${PICK_EXPORTED}`;

/** When the browser cannot open the file, for example because it was moved or another program holds it. */
export const FILE_UNREADABLE = 'Nothing was imported: that file could not be read. Try choosing it again.';

/** When the file's list is empty, or none of its entries has a title. */
export const NO_RECIPES_IN_FILE = `Nothing was imported: that file has no recipes with a title. ${PICK_EXPORTED}`;

/** Why an import stopped while its last chunk may still be saved on the server (a 409). */
export const IMPORT_STILL_SAVING = 'The service is still saving some of them.';

/** Why an import stopped when the service answered success with a body that is not JSON. */
export const IMPORT_ANSWER_UNREADABLE = "The service's answer could not be read.";

/**
 * What to do after a failure that needs no change to the file. True only for the same file, and
 * only while the page, and so its keys, stay loaded: a key covers a chunk's exact content.
 */
export const IMPORT_AGAIN_HINT =
  'The file still holds the rest: import it again unchanged, before reloading this page, and nothing is added twice.';

/**
 * The same when a daily limit stopped the import. The server forgets a chunk's key after 24 hours
 * (IdempotencyRecord.Retention), so a later try would add the recipes already imported again.
 */
export const IMPORT_AFTER_LIMIT_HINT =
  'To add the rest, keep this page open and import the same file again after the limit resets, but within 24 hours. Nothing is added twice.';

const NAMED_TITLES = 3;
const LISTED_PLACES = 10;
const MAX_TITLE_LENGTH = 40;

const plural = (count: number) => (count === 1 ? 'recipe' : 'recipes');
export const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
export const shortTitle = (title: string) =>
  title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH)}…` : title;
/** The recipe by its place in the file, as the API's own messages name it. */
const placeOf = (entry: ImportEntry) => `Recipe ${entry.position + 1}`;

/**
 * The failed request may have been saved all the same: no answer arrived, or not a final one, or
 * an attempt before the last one may have done its work.
 */
export function mayHaveBeenSaved(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.earlierAttemptMayHaveApplied || [409, 502, 503, 504].includes(err.status);
  }
  if (err instanceof SignInNotRenewedError) return err.mayHaveApplied;
  // fetch rejects with a TypeError when the connection fails. A SyntaxError is a success answer
  // whose body is not JSON: authenticatedFetch rethrows that one, and handles an error answer's
  // own bad body. (MSAL wraps its parse failures in an AuthError.)
  return err instanceof RequestTimeoutError || err instanceof TypeError || err instanceof SyntaxError;
}

/**
 * The reason, with the API's "Recipe 3: ..." (counted within the request) renumbered to the
 * recipe's place in the file, which is where the user has to look for it.
 */
function reasonFor({ error, chunk }: NonNullable<ImportOutcome['failure']>): string {
  if (isKeyedSaveStillRunning(error)) return IMPORT_STILL_SAVING;
  if (error instanceof SyntaxError) return IMPORT_ANSWER_UNREADABLE;
  const message = requestErrorMessage(error, 'Import failed');
  return sentence(
    message.replace(/^Recipe (\d+):/, (whole, n: string) => {
      const entry = chunk[Number(n) - 1];
      return entry ? `${placeOf(entry)}:` : whole;
    })
  );
}

/**
 * Names the first few by title and the next ones by place, so the user can find them, and counts
 * the rest. Sorted here: those the API found too large come after the ones too large to send.
 */
function tooLargeNote(tooLarge: ImportEntry[]): string {
  const inFileOrder = [...tooLarge].sort((a, b) => a.position - b.position);
  const named = inFileOrder.slice(0, NAMED_TITLES).map((e) => `"${shortTitle(e.title)}"`).join(', ');
  const others = inFileOrder.slice(NAMED_TITLES);
  const places = others.slice(0, LISTED_PLACES).map(placeOf).join(', ');
  const unlisted = others.length - LISTED_PLACES;
  const rest = unlisted > 0 ? `, and ${unlisted} further on in the file` : '';
  const more = others.length > 0 ? ` and ${others.length} more (${places}${rest})` : '';
  return `Too large to import: ${named}${more}.`;
}

/**
 * What to do about the recipes not imported. When the file must be changed first (the API refused
 * an entry, or one is too large), the changed file's chunks get new keys, so the recipes already
 * imported would be added again: the user is told which to take out. Chunks go in file order and
 * the import stops at the first failure, a chunk sent as two halves included, so those are all the
 * recipes before the failed chunk, less any too large.
 */
function nextStep({ imported, tooLarge, failure }: ImportOutcome): string | null {
  if (!failure) {
    if (tooLarge.length === 0) return null;
    // Everything else is in, and its keys are forgotten: even this same file would add it again.
    return imported > 0
      ? 'The others are in, and importing this file again would add them again: put only the too large ones, made smaller, in a new file.'
      : 'Make them smaller, then import the file again.';
  }
  const { error, chunk } = failure;
  const refused = error instanceof ApiError && error.status === 400;
  if (!refused && tooLarge.length === 0) return asksForLongWait(error) ? IMPORT_AFTER_LIMIT_HINT : IMPORT_AGAIN_HINT;

  const steps: string[] = [];
  if (imported > 0) {
    const except = tooLarge.some((e) => e.position < chunk[0].position) ? ', except those too large' : '';
    steps.push(
      `Before you import a corrected file, take out the recipes already imported, or they are added again: all those before ${placeOf(chunk[0])}${except}.`
    );
  }
  if (mayHaveBeenSaved(error)) {
    const last = chunk[chunk.length - 1];
    const which = chunk.length > 1 ? `${placeOf(chunk[0])} to ${placeOf(last)}` : placeOf(last);
    steps.push(`${which} may be saved already: check your list before importing a corrected file.`);
  }
  return steps.length > 0 ? steps.join(' ') : 'Nothing was imported: correct the file, then import it again.';
}

/** The message shown when an import ends, however it ended. */
export function importMessage(outcome: ImportOutcome): string {
  const { total, imported, tooLarge, failure } = outcome;
  if (total === 0) return NO_RECIPES_IN_FILE;
  const links = droppedLinksNote(outcome.droppedLinks);
  const left = total - imported;
  const { skipped = 0 } = outcome;
  const since = outcome.repeated ? ' when this import began' : '';
  const skippedNote = `${skipped} already in your list${since} ${skipped === 1 ? 'was' : 'were'} skipped.`;
  if (!failure && left <= 0) {
    return `Imported ${imported} ${plural(imported)}${links}${skipped > 0 ? `. ${skippedNote}` : ''}`;
  }

  const parts = [`Imported ${imported} of ${total} ${plural(total)}${links}.`];
  if (skipped > 0) parts.push(skippedNote);
  if (failure) {
    const what = mayHaveBeenSaved(failure.error) ? 'not confirmed as imported' : 'not imported';
    parts.push(`${left} ${what}: ${reasonFor(failure)}`);
  } else {
    parts.push(`${left} not imported.`);
    // A repeated import gets back what its first try saved, less any recipe deleted since.
    if (left > tooLarge.length) parts.push('The service left out any deleted since an earlier try.');
  }
  if (tooLarge.length > 0) parts.push(tooLargeNote(tooLarge));
  const next = nextStep(outcome);
  if (next) parts.push(next);
  return parts.join(' ');
}
