// Writing to this browser's localStorage, with a message the user can act on when it fails.
import { isDomException } from '../utils/errors';

export const STORAGE_FULL =
  "This browser's storage for this site is full, so nothing was saved. Delete recipes you no longer need, then try again.";

export const STORAGE_BLOCKED =
  "This browser doesn't let this site store data, so nothing was saved. Allow it in the browser's settings, then try again.";

/** Nothing was stored. The browser's own error, whose text is not for users, is kept as `cause`. */
export class BrowserStorageError extends Error {
  // Declared here because the project's lib is ES2020, whose Error type has no `cause`.
  readonly cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'BrowserStorageError';
    this.cause = cause;
  }
}

/** localStorage.setItem, but storage that is full or blocked throws a BrowserStorageError. */
export function storeInBrowser(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    // setItem throws QuotaExceededError when storage is full, and reading `localStorage` throws
    // SecurityError when the browser blocks it. Anything else is a bug and is rethrown.
    if (isDomException(err, 'QuotaExceededError')) throw new BrowserStorageError(STORAGE_FULL, err);
    if (isDomException(err, 'SecurityError')) throw new BrowserStorageError(STORAGE_BLOCKED, err);
    throw err;
  }
}
