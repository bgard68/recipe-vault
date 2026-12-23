// The meal plan and the shopping list over HTTP: each is one document per user, read and written
// whole, with its version in ETag and If-Match. kitchenApi.ts picks this or kitchenLocal.ts.
import type { DocumentKind } from '../utils/kitchenSanitize';
import { readDocument, withUnknownFields, type ReadDocument, type UnknownFields } from '../utils/storedDocument';
import { API_BASE_URL } from './apiBaseUrl';
import {
  authenticatedFetch,
  type AuthenticatedFetchDependencies,
  type AuthenticatedRequestOptions,
  type FetchedJson,
} from './authenticatedFetch';
import { getApiBearerToken } from './authEntra';

export type KitchenPath = '/api/meal-plan' | '/api/shopping-list';

/** A document as stored, and the version to send back when changing it. */
export interface StoredDocument<T> extends ReadDocument<T> {
  etag: string;
}

export type DocumentRequestOptions = Pick<AuthenticatedRequestOptions, 'signal' | 'isSessionCurrent'>;

export interface SaveDocumentOptions extends DocumentRequestOptions {
  /**
   * Called at once, before the save is sent: whether it goes on when the page is closed. That is not
   * true yet while its token is being renewed (docs/ARCHITECTURE.md). Called again, with false, when
   * a try failed: only the page can send the next one.
   */
  onSend?: (outlivesPage: boolean) => void;
  /** What the version `etag` was read with, to store again. */
  unknown?: UnknownFields;
}

const DEFAULT_DEPENDENCIES: AuthenticatedFetchDependencies = { getToken: getApiBearerToken };
let dependencies = DEFAULT_DEPENDENCIES;

/** Test seam only, as replaceApiDependenciesForTests in recipesHttp.ts. Returns the undo. */
export function replaceKitchenDependenciesForTests(deps: AuthenticatedFetchDependencies): () => void {
  dependencies = deps;
  return () => {
    dependencies = DEFAULT_DEPENDENCIES;
  };
}

/**
 * A browser finishes a `keepalive` request after its page is closed, but refuses one when the
 * bodies under way add up to more than 64 KiB. Nothing else in the app uses `keepalive`, so a
 * document may have all that the other one leaves free. One that does not fit is sent the ordinary
 * way, which works except while the page is being closed.
 */
const MAX_KEEPALIVE_BYTES = 64_000;
let keepaliveBytes = 0;

/**
 * Untrusted input. An answer that is not such a document, or has no version, is an error and not
 * an empty document: the next save would replace what the user has stored with nothing.
 */
function checked<T>(kind: DocumentKind<T>, { body, etag }: FetchedJson<unknown>): StoredDocument<T> {
  const read = readDocument(kind, body);
  if (read === null || etag === null) throw new Error('The recipe service gave an answer that cannot be used.');
  return { ...read, etag };
}

export async function httpLoadDocument<T>(
  path: KitchenPath,
  kind: DocumentKind<T>,
  options: DocumentRequestOptions
): Promise<StoredDocument<T>> {
  const url = `${API_BASE_URL}${path}`;
  return checked(kind, await authenticatedFetch<unknown>(url, { method: 'GET' }, options, dependencies));
}

/** Throws a 412 ApiError when the stored document is no longer the version `etag`. */
export async function httpSaveDocument<T>(
  path: KitchenPath,
  kind: DocumentKind<T>,
  value: T,
  etag: string,
  { onSend, unknown, ...request }: SaveDocumentOptions
): Promise<StoredDocument<T>> {
  const options: AuthenticatedRequestOptions = { ...request, onResend: () => onSend?.(false) };
  const body = JSON.stringify(withUnknownFields(kind, value, unknown));
  const bytes = new TextEncoder().encode(body).length;
  const keepalive = keepaliveBytes + bytes <= MAX_KEEPALIVE_BYTES;
  const reserved = keepalive ? bytes : 0;
  keepaliveBytes += reserved;
  onSend?.(keepalive);
  try {
    const init: RequestInit = { method: 'PUT', body, headers: { 'If-Match': etag }, keepalive };
    return checked(kind, await authenticatedFetch<unknown>(`${API_BASE_URL}${path}`, init, options, dependencies));
  } finally {
    keepaliveBytes -= reserved;
  }
}
