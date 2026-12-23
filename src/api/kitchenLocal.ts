// The meal plan and the shopping list in browser-only mode (the demo and the local preview): each
// under its own localStorage key per user id, with the API's rules for versions and limits.
import { ApiError } from '../utils/errors';
import type { DocumentKind } from '../utils/kitchenSanitize';
import { readDocument, withUnknownFields, type UnknownFields } from '../utils/storedDocument';
import type { StoredDocument } from './kitchenHttp';

/** The version of a document that was never saved, as the API gives it. */
export const NEVER_SAVED = '"none"';

/** Far more than a full document needs; anything longer was not written by this app. */
const MAX_STORED_LENGTH = 2_000_000;

/** `name` is 'meal-plan' or 'shopping-list'. */
export function kitchenStorageKey(name: string, userId: string): string {
  return `recipe-vault.${name}.v1.${userId}`;
}

/** The stored text is its own version: it differs exactly when the document was changed. */
function versionOf(raw: string | null): string {
  return raw ?? NEVER_SAVED;
}

function parseStored(raw: string | null): unknown {
  if (raw === null || raw.length > MAX_STORED_LENGTH) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    // JSON.parse throws SyntaxError on text this app did not write. It cannot be shown or
    // repaired, so the document counts as empty. Anything else is a bug and is rethrown.
    if (!(err instanceof SyntaxError)) throw err;
    return null;
  }
}

// No catch around localStorage here or below: when the browser blocks storage or it is full, the
// error reaches useUserDocument, which shows it and keeps the change.
export function localLoadDocument<T>(key: string, kind: DocumentKind<T>): StoredDocument<T> {
  const raw = localStorage.getItem(key);
  return { ...(readDocument(kind, parseStored(raw)) ?? { value: kind.empty }), etag: versionOf(raw) };
}

/**
 * Throws a 412 ApiError, as the API does, when another tab changed the document since `etag`.
 * Nothing is awaited between the check and the write, so nothing else in this tab comes between.
 */
export function localSaveDocument<T>(
  key: string,
  kind: DocumentKind<T>,
  value: T,
  etag: string,
  unknown?: UnknownFields
): StoredDocument<T> {
  const refusal = kind.refusal(value);
  if (refusal) throw new ApiError(refusal, 400);
  if (versionOf(localStorage.getItem(key)) !== etag) {
    throw new ApiError(`The ${kind.name} was changed in another tab.`, 412);
  }
  const raw = JSON.stringify(withUnknownFields(kind, value, unknown));
  localStorage.setItem(key, raw);
  return { value, ...(unknown && { unknown }), etag: versionOf(raw) };
}

export function localForgetDocument(key: string): void {
  localStorage.removeItem(key);
}
